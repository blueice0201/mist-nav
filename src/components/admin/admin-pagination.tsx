import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";

export function AdminPagination({ page, pageSize, total, disabled, onPageChange }: {
  page: number; pageSize: number; total: number; disabled: boolean; onPageChange: (page: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageNumbers = totalPages <= 7 ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : [...new Set([1, 2, page, totalPages - 1, totalPages])].sort((a, b) => a - b);
  const pageItems: (number | string)[] = [];
  pageNumbers.forEach((number, index) => {
    const previous = pageNumbers[index - 1];
    if (previous !== undefined && number - previous === 2) pageItems.push(previous + 1);
    else if (previous !== undefined && number - previous > 2) pageItems.push(`gap-${number}`);
    pageItems.push(number);
  });

  return <div className="admin-pagination">
    <span>共 {total} 条 · 第 {page} / {totalPages} 页</span>
    <nav className="admin-pagination-controls" aria-label="列表分页">
      <Tooltip content="首页"><Button type="button" variant="ghost" size="sm" aria-label="首页" disabled={disabled || page <= 1} onClick={() => onPageChange(1)}><ChevronsLeft size={15} aria-hidden="true" /></Button></Tooltip>
      <Tooltip content="上一页"><Button type="button" variant="ghost" size="sm" aria-label="上一页" disabled={disabled || page <= 1} onClick={() => onPageChange(page - 1)}><ChevronLeft size={15} aria-hidden="true" /></Button></Tooltip>
      {pageItems.map((item) => typeof item === "number"
        ? <Tooltip key={item} content={page === item ? `当前第 ${item} 页` : `跳转到第 ${item} 页`}><Button type="button" variant="ghost" size="sm" aria-label={`第 ${item} 页`} aria-current={page === item ? "page" : undefined} disabled={disabled} onClick={() => onPageChange(item)}>{item}</Button></Tooltip>
        : <span key={item} aria-hidden="true">…</span>)}
      <Tooltip content="下一页"><Button type="button" variant="ghost" size="sm" aria-label="下一页" disabled={disabled || page >= totalPages} onClick={() => onPageChange(page + 1)}><ChevronRight size={15} aria-hidden="true" /></Button></Tooltip>
      <Tooltip content="尾页"><Button type="button" variant="ghost" size="sm" aria-label="尾页" disabled={disabled || page >= totalPages} onClick={() => onPageChange(totalPages)}><ChevronsRight size={15} aria-hidden="true" /></Button></Tooltip>
    </nav>
  </div>;
}
