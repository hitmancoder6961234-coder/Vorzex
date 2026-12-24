import { ChevronRight } from "lucide-react";
import { cx } from "./ui";

/**
 * Responsive table: a real <table> from md up, stacked cards on phones.
 * columns: [{ key, header, render?, className?, align?, mobile?: "title" | "meta" | "hide" }]
 */
export default function DataTable({ columns, rows, onRowClick, rowKey = "id", dense, caption }) {
  const title = columns.find((c) => c.mobile === "title") || columns[0];
  const meta = columns.filter((c) => c !== title && c.mobile !== "hide");
  const cell = (c, r) => (c.render ? c.render(r) : r[c.key] ?? "—");
  return (
    <>
      <div className="scroll-thin hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          {caption && <caption className="sr-only">{caption}</caption>}
          <thead>
            <tr className="border-b border-line text-xs text-muted">
              {columns.map((c) => (
                <th key={c.key} scope="col" className={cx("whitespace-nowrap px-4 py-2.5 font-medium first:pl-5 last:pr-5", c.align === "right" && "text-right", c.className)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[rowKey]} onClick={onRowClick ? () => onRowClick(r) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onKeyDown={onRowClick ? (e) => e.key === "Enter" && onRowClick(r) : undefined}
                className={cx("border-b border-line last:border-0", onRowClick && "cursor-pointer transition hover:bg-surface-2 focus-visible:bg-surface-2")}>
                {columns.map((c) => (
                  <td key={c.key} className={cx("px-4 align-middle first:pl-5 last:pr-5", dense ? "py-2" : "py-3", c.align === "right" && "text-right tabular", c.className)}>
                    {cell(c, r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="divide-y divide-line md:hidden">
        {rows.map((r) => (
          <li key={r[rowKey]}>
            <div role={onRowClick ? "button" : undefined} tabIndex={onRowClick ? 0 : undefined}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              className={cx("flex items-start gap-3 px-4 py-3", onRowClick && "active:bg-surface-2")}>
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="text-sm font-medium text-fg">{cell(title, r)}</div>
                <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  {meta.map((c) => (
                    <div key={c.key} className="flex min-w-0 items-center gap-1.5">
                      <dt className="text-faint">{c.header}</dt>
                      <dd className="min-w-0 text-fg">{cell(c, r)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              {onRowClick && <ChevronRight className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
