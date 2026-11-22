import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * shadcn-styled tabs without a Radix runtime: the review screens' tabs are
 * links (`?tab=`) or buttons whose panels stay mounted, so this only supplies
 * the roles and the look. `TabsTrigger` renders whatever element is passed as
 * `as` (a router `Link`, a `button`).
 */
export const TabsList = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div role="tablist" className={cn("inline-flex items-center gap-1 border-b border-border", className)} {...props} />
);

export const tabTriggerClass = (selected: boolean, className?: string): string =>
  cn(
    "inline-flex items-center gap-1 border-b-2 px-3 py-2 text-xs font-semibold tracking-wide whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring",
    selected ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
    className,
  );

export const TabsContent = ({ className, hidden, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div role="tabpanel" hidden={hidden} className={cn(className)} {...props} />
);
