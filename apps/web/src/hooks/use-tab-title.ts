import { useEffect } from "react";

/** Shows `title` in the browser tab while mounted, so progress is visible from another tab. */
export function useTabTitle(title: string): void {
  useEffect(() => {
    const before = document.title;
    return () => {
      document.title = before;
    };
  }, []);
  useEffect(() => {
    document.title = title;
  }, [title]);
}
