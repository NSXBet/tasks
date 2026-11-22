import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

// shadcn/ui badge (new-york) plus the tones the review screens use.
const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-muted text-muted-foreground",
        outline: "border-border text-foreground",
        open: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
        done: "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
        sent: "border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-300",
        res: "border-border bg-muted text-muted-foreground",
        dis: "border-border bg-muted text-muted-foreground line-through",
        destructive: "border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300",
      },
    },
    defaultVariants: { variant: "secondary" },
  },
);

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export const Badge = ({ className, variant, ...props }: BadgeProps) => <span className={cn(badgeVariants({ variant }), className)} {...props} />;
export { badgeVariants };
