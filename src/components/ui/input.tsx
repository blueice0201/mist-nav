import * as React from "react";
import { cn } from "@/lib/utils";
import { InputSweep } from "./input-sweep";
export function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return <span className="input-frame"><input type={type} className={cn("ui-input", className)} {...props} /><InputSweep /></span>;
}
