"use client";
import { Button } from "@/components/ui/button";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return <main className="error-page"><h1>空间暂时走神了</h1><p>页面加载遇到问题，请重新尝试。</p><Button onClick={reset}>重新加载</Button></main>;
}
