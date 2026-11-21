import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** shadcn's class merger. */
export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs));
