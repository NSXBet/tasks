import { useMemo } from "react";
import { useRpcQuery } from "@/lib/queries";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { useViews } from "@/store/views";
import { matches } from "./model";

/** The project's board (`board.get`) and the issues the filter bar and search box let through. */
export const useIssues = (project: string) => {
  const board = useRpcQuery("board.get", {}, { project });
  const filter = useViews((state) => state.filter);
  const query = useViews((state) => state.query);
  const all: readonly Issue[] = board.data?.issues ?? [];
  const visible = useMemo(() => all.filter((issue) => matches(issue, filter, query)), [all, filter, query]);
  return { board, all, visible };
};
