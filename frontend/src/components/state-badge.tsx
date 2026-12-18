import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const STATE_STYLES: Record<string, string> = {
  running: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-transparent",
  exited: "bg-destructive/20 text-destructive border-transparent",
  dead: "bg-destructive/20 text-destructive border-transparent",
  paused: "bg-amber-500/20 text-amber-700 dark:text-amber-300 border-transparent",
  restarting: "bg-amber-500/20 text-amber-700 dark:text-amber-300 border-transparent",
  created: "bg-secondary text-muted-foreground border-transparent",
  removing: "bg-secondary text-muted-foreground border-transparent",
};

export function stateLabel(state: string): string {
  if (!state) return "unknown";
  return state.charAt(0).toUpperCase() + state.slice(1);
}

export function StateBadge({ state, className }: { state: string; className?: string }) {
  return (
    <Badge variant="outline" className={cn(STATE_STYLES[state] ?? STATE_STYLES.created, className)}>
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          state === "running" ? "bg-emerald-500" : state === "exited" || state === "dead" ? "bg-destructive" : "bg-muted-foreground",
        )}
      />
      {stateLabel(state)}
    </Badge>
  );
}
