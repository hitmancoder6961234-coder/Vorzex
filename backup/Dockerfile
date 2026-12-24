# Vorzex backup agent: pg_dump (same major version as the database) + rclone for Google Drive.
FROM postgres:16-alpine
RUN apk add --no-cache rclone tini jq \
 && addgroup -g 10001 vorzex && adduser -D -u 10001 -G vorzex -h /home/vorzex vorzex
COPY --chmod=755 agent.sh /usr/local/bin/vorzex-backup
USER 10001:10001
ENV HOME=/home/vorzex XDG_CACHE_HOME=/tmp RCLONE_CONFIG=/config/rclone.conf
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["/usr/local/bin/vorzex-backup"]
