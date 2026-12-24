#!/usr/bin/env python3
"""Vorzex Monitoring Agent.

A small, read-only Linux agent. It collects system metrics, the busiest processes and important system events
on this machine and PUSHES them to the central Vorzex API over outbound HTTPS. No inbound ports, no public IP and
no tunnel are needed on the monitored server. It never runs commands sent by the server.

Python 3.6+ standard library only. Configuration (environment or /etc/vorzex-agent/agent.conf, KEY=VALUE):
    VORZEX_URL        https://vorzex.example.com
    VORZEX_SERVER_ID  12
    VORZEX_TOKEN      vzx_...            (unique to this server)
Optional:
    VORZEX_PROC_ROOT  /proc               (/host/proc when running in a container)
    VORZEX_SYS_ROOT   /sys
    VORZEX_ROOTFS     /                   (filesystem whose usage is reported)
    VORZEX_STATE_DIR  /var/lib/vorzex-agent (bounded buffer of unsent reports)
    VORZEX_EVENTS     auto|off           (read error events from the systemd journal)
"""
import json
import os
import platform
import signal
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from collections import deque

AGENT_VERSION = "1.0.0"
HEARTBEAT_S = 60
MAX_BUFFER = 288            # reports kept while the central API is unreachable (1 day at 5 minutes)
MAX_BUFFER_BYTES = 4 * 1024 * 1024
TOP_N = 5
MAX_EVENTS = 40
USER_AGENT = "vorzex-agent/" + AGENT_VERSION


def log(msg):
    sys.stdout.write("%s %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), msg))
    sys.stdout.flush()


def load_config(path="/etc/vorzex-agent/agent.conf"):
    cfg = {}
    if os.path.exists(path):
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    cfg[k.strip()] = v.strip().strip('"').strip("'")
    for k, v in os.environ.items():
        if k.startswith("VORZEX_"):
            cfg[k] = v
    return cfg


def _read(path, default=None):
    try:
        with open(path) as f:
            return f.read()
    except (OSError, IOError):
        return default


# ---------------------------------------------------------------- collection
class Collector(object):
    def __init__(self, proc="/proc", sys_root="/sys", rootfs="/", events="auto"):
        self.proc, self.sys, self.rootfs = proc, sys_root, rootfs
        # inside a container /host/proc/net is the container's network; use the host's init process instead
        self.netdir = os.path.join(proc, "1", "net") if proc != "/proc" else os.path.join(proc, "net")
        self.clk = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
        self.page = os.sysconf("SC_PAGE_SIZE") if hasattr(os, "sysconf") else 4096
        self.prev_cpu = None
        self.prev_t = None
        self.prev_disk = None
        self.prev_net = None
        self.prev_proc = {}
        self.boot_time = self._boot_time()
        self.events_enabled = events != "off" and proc == "/proc" and self._has_journal()
        self.journal_cursor = None
        self.errors = []

    # ---- helpers
    def _safe(self, name, fn, default=None):
        try:
            return fn()
        except Exception as exc:  # unsupported metric must not break the whole report
            self.errors.append("%s: %s" % (name, str(exc)[:120]))
            return default

    def _boot_time(self):
        for line in (_read(os.path.join(self.proc, "stat"), "") or "").splitlines():
            if line.startswith("btime "):
                return int(line.split()[1])
        return int(time.time() - float((_read(os.path.join(self.proc, "uptime"), "0") or "0").split()[0]))

    @staticmethod
    def _has_journal():
        for d in os.environ.get("PATH", "/usr/bin:/bin").split(":"):
            if os.path.exists(os.path.join(d, "journalctl")):
                return True
        return False

    # ---- static system information
    def system_info(self):
        osr = {}
        for line in (_read(os.path.join(self.rootfs, "etc/os-release"), "") or "").splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                osr[k] = v.strip().strip('"')
        uname = os.uname()
        hostname = (_read(os.path.join(self.rootfs, "etc/hostname"), "") or "").strip() if self.rootfs != "/" else ""
        cpuinfo = _read(os.path.join(self.proc, "cpuinfo"), "") or ""
        model = next((l.split(":", 1)[1].strip() for l in cpuinfo.splitlines() if l.startswith("model name")), "")
        cores = sum(1 for l in cpuinfo.splitlines() if l.startswith("processor")) or os.cpu_count()
        mem = self._meminfo()
        st = self._safe("disk", lambda: os.statvfs(self.rootfs))
        interfaces = []
        netsys = os.path.join(self.sys, "class", "net")
        for name in sorted(self._net_counters().keys()):
            state = (_read(os.path.join(netsys, name, "operstate"), "unknown") or "unknown").strip()
            interfaces.append({"name": name, "state": state,
                               "mac": (_read(os.path.join(netsys, name, "address"), "") or "").strip()[:17]})
        return {
            "hostname": hostname or socket.gethostname(),
            "os_name": osr.get("PRETTY_NAME") or osr.get("NAME") or platform.system(),
            "os_id": osr.get("ID", ""), "os_version": osr.get("VERSION_ID", ""),
            "kernel": uname.release, "arch": uname.machine, "cpu_model": model[:120], "cpu_cores": cores,
            "mem_total": mem.get("MemTotal"),
            "disk_total": (st.f_blocks * st.f_frsize) if st else None,
            "boot_time": self.boot_time, "interfaces": interfaces[:16],
            "python": platform.python_version(), "events_supported": self.events_enabled,
        }

    # ---- metrics
    def _meminfo(self):
        out = {}
        for line in (_read(os.path.join(self.proc, "meminfo"), "") or "").splitlines():
            parts = line.split()
            if len(parts) >= 2:
                out[parts[0].rstrip(":")] = int(parts[1]) * 1024
        return out

    def _cpu_times(self):
        lines = (_read(os.path.join(self.proc, "stat"), "") or "").splitlines()
        res = {}
        for l in lines:
            if l.startswith("cpu"):
                p = l.split()
                vals = [int(x) for x in p[1:9]]
                res[p[0]] = vals
        return res

    @staticmethod
    def _busy(a, b):
        da = [y - x for x, y in zip(a, b)]
        total = sum(da)
        idle = da[3] + da[4]           # idle + iowait
        return (100.0 * (total - idle) / total if total > 0 else 0.0), (100.0 * da[4] / total if total > 0 else 0.0)

    def _disk_counters(self):
        """Bytes read/written by whole disks (partitions are skipped so nothing is counted twice)."""
        skip = ("loop", "ram", "zram", "dm-", "sr", "fd", "md")
        try:
            whole = set(os.listdir(os.path.join(self.sys, "block")))
        except OSError:
            whole = None
        read = write = 0
        for line in (_read(os.path.join(self.proc, "diskstats"), "") or "").splitlines():
            p = line.split()
            if len(p) < 14 or p[2].startswith(skip):
                continue
            if whole is not None and p[2] not in whole:
                continue
            read += int(p[5]) * 512
            write += int(p[9]) * 512
        return read, write

    def _net_counters(self):
        out = {}
        for line in (_read(os.path.join(self.netdir, "dev"), "") or "").splitlines()[2:]:
            if ":" not in line:
                continue
            name, rest = line.split(":", 1)
            name = name.strip()
            if name == "lo" or name.startswith(("veth", "docker", "br-", "virbr", "cni", "flannel")):
                continue
            v = [int(x) for x in rest.split()]
            out[name] = {"rx": v[0], "rx_err": v[2], "rx_drop": v[3], "tx": v[8], "tx_err": v[10], "tx_drop": v[11]}
        return out

    def _tcp_conns(self):
        n = 0
        for f in ("tcp", "tcp6"):
            for line in (_read(os.path.join(self.netdir, f), "") or "").splitlines()[1:]:
                p = line.split()
                if len(p) > 3 and p[3] == "01":       # ESTABLISHED
                    n += 1
        return n

    def _temperature(self):
        base = os.path.join(self.sys, "class", "thermal")
        temps = []
        for z in os.listdir(base) if os.path.isdir(base) else []:
            v = _read(os.path.join(base, z, "temp"))
            if v and v.strip().lstrip("-").isdigit():
                t = int(v) / 1000.0
                if 0 < t < 150:
                    temps.append(t)
        return round(max(temps), 1) if temps else None

    def _pressure(self):
        out = {}
        for res in ("cpu", "memory", "io"):
            txt = _read(os.path.join(self.proc, "pressure", res))
            if txt:
                for line in txt.splitlines():
                    if line.startswith("some"):
                        out[res] = float(line.split()[1].split("=")[1])
        return out or None

    def metrics(self):
        now = time.time()
        cpu = self._cpu_times()
        if self.prev_cpu is None:          # first run: take a short baseline so CPU % is meaningful
            self.prev_cpu, self.prev_t = cpu, now
            self.prev_disk = self._safe("diskstats", self._disk_counters)
            self.prev_net = self._safe("netdev", self._net_counters)
            self._processes(prime=True)
            time.sleep(1.0)
            now, cpu = time.time(), self._cpu_times()
        dt = max(now - self.prev_t, 0.001)
        m = {}
        if "cpu" in cpu and "cpu" in self.prev_cpu:
            m["cpu_pct"], m["iowait_pct"] = [round(x, 2) for x in self._busy(self.prev_cpu["cpu"], cpu["cpu"])]
            m["per_core"] = [round(self._busy(self.prev_cpu[k], cpu[k])[0], 1)
                             for k in sorted(cpu, key=lambda c: int(c[3:]) if c[3:].isdigit() else -1)
                             if k != "cpu" and k in self.prev_cpu][:256]
        load = (_read(os.path.join(self.proc, "loadavg"), "") or "").split()
        if len(load) >= 4:
            m["load1"], m["load5"], m["load15"] = float(load[0]), float(load[1]), float(load[2])
            m["procs"] = int(load[3].split("/")[1])
        up = _read(os.path.join(self.proc, "uptime"))
        if up:
            m["uptime_s"] = float(up.split()[0])
        mem = self._meminfo()
        if mem.get("MemTotal"):
            avail = mem.get("MemAvailable", mem.get("MemFree", 0))
            m.update(mem_total=mem["MemTotal"], mem_avail=avail, mem_used=mem["MemTotal"] - avail,
                     mem_pct=round(100.0 * (mem["MemTotal"] - avail) / mem["MemTotal"], 2))
            if mem.get("SwapTotal"):
                m["swap_pct"] = round(100.0 * (mem["SwapTotal"] - mem.get("SwapFree", 0)) / mem["SwapTotal"], 2)
            else:
                m["swap_pct"] = 0.0
        st = self._safe("disk", lambda: os.statvfs(self.rootfs))
        if st and st.f_blocks:
            total, avail = st.f_blocks * st.f_frsize, st.f_bavail * st.f_frsize
            used = total - st.f_bfree * st.f_frsize
            m.update(disk_total=total, disk_used=used, disk_pct=round(100.0 * used / (used + avail), 2) if used + avail else None)
        disk = self._safe("diskstats", self._disk_counters)
        if disk and self.prev_disk:
            m["disk_read_bps"] = max(0.0, (disk[0] - self.prev_disk[0]) / dt)
            m["disk_write_bps"] = max(0.0, (disk[1] - self.prev_disk[1]) / dt)
        net = self._safe("netdev", self._net_counters)
        if net and self.prev_net:
            keys = [k for k in net if k in self.prev_net]
            delta = lambda f: sum(max(0, net[k][f] - self.prev_net[k][f]) for k in keys)  # noqa: E731
            m["net_in_bps"], m["net_out_bps"] = delta("rx") / dt, delta("tx") / dt
            m["net_err_ps"] = (delta("rx_err") + delta("tx_err")) / dt
            m["net_drop_ps"] = (delta("rx_drop") + delta("tx_drop")) / dt
        m["tcp_conns"] = self._safe("tcp", self._tcp_conns)
        m["temp_c"] = self._safe("thermal", self._temperature)
        m["pressure"] = self._safe("pressure", self._pressure)
        self.prev_cpu, self.prev_t, self.prev_disk, self.prev_net = cpu, now, disk, net
        return {k: (round(v, 3) if isinstance(v, float) else v) for k, v in m.items() if v is not None}

    def _processes(self, prime=False):
        """Busiest processes by CPU (since the last collection) and by memory. Names only, never command lines."""
        now = time.time()
        total_mem = self._meminfo().get("MemTotal") or 1
        cur, rows = {}, []
        for pid in os.listdir(self.proc):
            if not pid.isdigit():
                continue
            stat = _read(os.path.join(self.proc, pid, "stat"))
            if not stat:
                continue
            try:
                name = stat[stat.index("(") + 1:stat.rindex(")")]
                f = stat[stat.rindex(")") + 2:].split()
                state, ppid = f[0], int(f[1])
                ticks = int(f[11]) + int(f[12])
                start = self.boot_time + int(f[19]) / float(self.clk)
                rss = int(f[21]) * self.page
            except (ValueError, IndexError):
                continue
            cur[pid] = (ticks, now)
            if prime:
                continue
            prev = self.prev_proc.get(pid)
            cpu = 0.0
            if prev and now > prev[1]:
                cpu = 100.0 * (ticks - prev[0]) / float(self.clk) / (now - prev[1])
            rows.append({"pid": int(pid), "ppid": ppid, "name": name[:64], "state": state,
                         "cpu_pct": round(max(cpu, 0.0), 2), "mem_pct": round(100.0 * rss / total_mem, 2),
                         "rss": rss, "started_at": int(start)})
        self.prev_proc = cur
        if prime:
            return None
        return {"total": len(cur),
                "top_cpu": sorted(rows, key=lambda r: -r["cpu_pct"])[:TOP_N],
                "top_mem": sorted(rows, key=lambda r: -r["rss"])[:TOP_N]}

    def processes(self):
        return self._safe("processes", self._processes)

    def events(self):
        """Errors from the systemd journal since the last report: failed services, OOM kills, kernel errors."""
        if not self.events_enabled:
            return []
        cmd = ["journalctl", "-o", "json", "--no-pager", "-p", "0..4", "-n", str(MAX_EVENTS * 3)]
        cmd += ["--after-cursor", self.journal_cursor] if self.journal_cursor else ["--since", "-10min"]
        try:
            out = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10).stdout
        except Exception as exc:
            self.errors.append("journal: %s" % str(exc)[:120])
            return []
        events = []
        for line in out.decode("utf-8", "replace").splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                continue
            self.journal_cursor = e.get("__CURSOR", self.journal_cursor)
            msg = e.get("MESSAGE")
            if isinstance(msg, list):
                msg = bytes(msg).decode("utf-8", "replace")
            if not msg:
                continue
            prio = int(e.get("PRIORITY", 6))
            unit = e.get("_SYSTEMD_UNIT") or e.get("SYSLOG_IDENTIFIER") or ("kernel" if e.get("_TRANSPORT") == "kernel" else "system")
            low = msg.lower()
            kind = ("oom" if "out of memory" in low or "oom-kill" in low or "killed process" in low else
                    "service_failed" if "failed with result" in low or "failed to start" in low else
                    "segfault" if "segfault" in low else
                    "disk_error" if "i/o error" in low or "ext4-fs error" in low or "xfs" in low and "error" in low else
                    "kernel" if unit == "kernel" else "error" if prio <= 3 else "warning")
            if kind == "warning" and unit != "kernel":
                continue     # ordinary warnings are noise; keep errors and known patterns
            ts = int(e.get("__REALTIME_TIMESTAMP", "0") or 0) / 1e6
            events.append({"ts": ts or time.time(), "level": "error" if prio <= 3 else "warning", "kind": kind,
                           "source": str(unit)[:80], "message": msg[:500]})
        return events[-MAX_EVENTS:]


# ---------------------------------------------------------------- transport
class Client(object):
    def __init__(self, url, server_id, token, timeout=15):
        self.base = url.rstrip("/") + "/api/v1/agent"
        self.headers = {"Authorization": "Bearer " + token, "X-Vorzex-Server": str(server_id),
                        "Content-Type": "application/json", "User-Agent": USER_AGENT}
        self.timeout = timeout
        self.ctx = ssl.create_default_context()

    def call(self, method, path, body=None):
        data = json.dumps(body, separators=(",", ":")).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=self.headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=self.ctx) as r:
                return r.status, json.loads(r.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            try:
                detail = json.loads(e.read().decode()).get("detail", "")
            except Exception:
                detail = ""
            return e.code, {"detail": detail}


class Buffer(object):
    """Unsent reports, bounded by count and size, kept on disk so a restart does not lose them."""

    def __init__(self, state_dir):
        self.path = os.path.join(state_dir, "buffer.jsonl") if state_dir else None
        self.items = deque(maxlen=MAX_BUFFER)
        if self.path and os.path.exists(self.path):
            for line in (_read(self.path, "") or "").splitlines():
                try:
                    self.items.append(json.loads(line))
                except ValueError:
                    pass

    def add(self, item):
        self.items.append(item)
        while self.items and sum(len(json.dumps(i)) for i in self.items) > MAX_BUFFER_BYTES:
            self.items.popleft()
        self._save()

    def _save(self):
        if not self.path:
            return
        try:
            tmp = self.path + ".tmp"
            with open(tmp, "w") as f:
                for i in self.items:
                    f.write(json.dumps(i, separators=(",", ":")) + "\n")
            os.replace(tmp, self.path)
        except OSError:
            pass


class Agent(object):
    def __init__(self, cfg):
        self.cfg = cfg
        for k in ("VORZEX_URL", "VORZEX_SERVER_ID", "VORZEX_TOKEN"):
            if not cfg.get(k):
                raise SystemExit("missing %s (set it in /etc/vorzex-agent/agent.conf)" % k)
        self.client = Client(cfg["VORZEX_URL"], cfg["VORZEX_SERVER_ID"], cfg["VORZEX_TOKEN"])
        self.col = Collector(cfg.get("VORZEX_PROC_ROOT", "/proc"), cfg.get("VORZEX_SYS_ROOT", "/sys"),
                             cfg.get("VORZEX_ROOTFS", "/"), cfg.get("VORZEX_EVENTS", "auto"))
        state = cfg.get("VORZEX_STATE_DIR", "/var/lib/vorzex-agent")
        self.buffer = Buffer(state if os.path.isdir(state) and os.access(state, os.W_OK) else None)
        self.interval = 300
        self.collect = {"processes": True, "events": True}
        self.running = True
        self.backoff_until = 0

    def stop(self, *_):
        self.running = False

    def apply_config(self, conf):
        if isinstance(conf, dict):
            iv = conf.get("interval_s")
            if isinstance(iv, int) and 30 <= iv <= 86400 and iv != self.interval:
                log("monitoring interval is now %ss" % iv)
                self.interval = iv
            if isinstance(conf.get("collect"), dict):
                self.collect.update(conf["collect"])

    def _handle_status(self, status, body, what):
        if status in (401, 403):
            log("%s refused: %s - check the server ID and token (retrying in 5 minutes)" % (what, body.get("detail")))
            self.backoff_until = time.time() + 300
            return False
        if status == 429:
            self.backoff_until = time.time() + 60
            return False
        if status >= 400:
            log("%s rejected (%s): %s" % (what, status, body.get("detail")))
        return 200 <= status < 300

    def heartbeat(self):
        status, body = self.client.call("POST", "/heartbeat", {"agent_version": AGENT_VERSION,
                                                               "system": self.col.system_info()})
        if self._handle_status(status, body, "heartbeat"):
            self.apply_config(body.get("config"))
            return True
        return False

    def report(self):
        self.col.errors = []
        payload = {"collected_at": time.time(), "agent_version": AGENT_VERSION, "metrics": self.col.metrics()}
        if self.collect.get("processes", True):
            payload["processes"] = self.col.processes()
        if self.collect.get("events", True):
            payload["events"] = self.col.events()
        payload["errors"] = self.col.errors[:20]
        return payload

    def send(self, payload):
        try:
            status, body = self.client.call("POST", "/metrics", payload)
        except Exception as exc:          # network down, DNS, TLS ...
            log("central API unreachable (%s), keeping the report" % str(exc)[:120])
            self.buffer.add(payload)
            return False
        if status >= 500 or status == 429:
            self.buffer.add(payload)
        ok = self._handle_status(status, body, "metrics")
        if ok:
            self.apply_config(body.get("config"))
        return ok

    def flush_buffer(self):
        while self.buffer.items and self.running:
            item = dict(self.buffer.items[0], buffered=True)
            try:
                status, _ = self.client.call("POST", "/metrics", item)
            except Exception:
                return
            if status >= 500 or status in (401, 403, 429):
                return
            self.buffer.items.popleft()   # sent, or rejected as invalid/duplicate: either way do not retry
            self.buffer._save()

    def run(self):
        signal.signal(signal.SIGTERM, self.stop)
        signal.signal(signal.SIGINT, self.stop)
        log("vorzex-agent %s starting for server %s -> %s" % (AGENT_VERSION, self.cfg["VORZEX_SERVER_ID"],
                                                              self.client.base))
        next_hb = next_report = 0.0
        while self.running:
            now = time.time()
            if now < self.backoff_until:
                time.sleep(1)
                continue
            try:
                if now >= next_hb:
                    if self.heartbeat():
                        self.flush_buffer()
                    next_hb = now + HEARTBEAT_S
                if now >= next_report:
                    self.send(self.report())
                    next_report = now + self.interval
            except Exception as exc:
                log("error: %s" % str(exc)[:200])      # never crash the loop
                next_hb = max(next_hb, now + 30)
            time.sleep(1)
        log("vorzex-agent stopped")


def main(argv):
    if "--version" in argv:
        print(AGENT_VERSION)
        return 0
    cfg = load_config(os.environ.get("VORZEX_CONFIG", "/etc/vorzex-agent/agent.conf"))
    if "--once" in argv:     # print one report (for checking what is collected)
        col = Collector(cfg.get("VORZEX_PROC_ROOT", "/proc"), cfg.get("VORZEX_SYS_ROOT", "/sys"), cfg.get("VORZEX_ROOTFS", "/"))
        print(json.dumps({"system": col.system_info(), "metrics": col.metrics(), "processes": col.processes(),
                          "events": col.events(), "errors": col.errors}, indent=2))
        return 0
    Agent(cfg).run()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
