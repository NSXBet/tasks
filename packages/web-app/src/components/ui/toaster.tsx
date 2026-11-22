import { cn } from "@/lib/utils";
import { useToasts } from "@/store/toast";

export const Toaster = () => {
  const items = useToasts((state) => state.items);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[200] flex flex-col gap-2" role="region" aria-label="notifications" aria-live="polite">
      {items.map((item) => (
        <div
          key={item.key}
          data-testid="toast"
          data-variant={item.error ? "error" : "info"}
          className={cn("rounded-md border px-3 py-2 text-sm shadow-md", item.error ? "border-red-500/50 bg-red-600 text-white" : "border-border bg-foreground text-background")}
        >
          {item.text}
        </div>
      ))}
    </div>
  );
};
