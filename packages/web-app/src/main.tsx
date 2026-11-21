import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { connectLive } from "@/lib/live";
import { projectFromPath } from "@/lib/project";
import { createAppRouter } from "@/router";
import "./index.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: 1 } } });
const router = createAppRouter();

// One live connection for the page; it watches whichever project the address names.
const live = connectLive(queryClient);
const follow = (pathname: string): void => { const key = projectFromPath(pathname); if (key !== null) live.watch(key); };
follow(location.pathname);
router.subscribe("onResolved", ({ toLocation }) => follow(toLocation.pathname));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
