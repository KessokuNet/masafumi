import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ExternalLink,
  HardDrive,
  RotateCcw,
  RotateCw,
  Save,
  Search,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type ItzgProperty, type MinecraftSummary } from "@/lib/api";
import { cn } from "@/lib/utils";

const SECRET_VALUE = "redacted";

const CATEGORIES: Array<{ id: string; label: string }> = [
  { id: "all", label: "All" },
  { id: "gameplay", label: "Gameplay" },
  { id: "world", label: "World" },
  { id: "players", label: "Players & Access" },
  { id: "performance", label: "Performance & Network" },
  { id: "controls", label: "Resource Pack & Controls" },
];

function effectiveDisplay(prop: ItzgProperty): string {
  return prop.value ?? prop.default_value;
}

function normalizeBool(v: string | null | undefined, fallback: string): boolean {
  const s = (v ?? fallback).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

export function PropertiesPanel({ minecraft }: { minecraft: MinecraftSummary }) {
  const queryClient = useQueryClient();
  const container = minecraft.container;

  const [category, setCategory] = useState<string>("gameplay");
  const [search, setSearch] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string | null>>({});
  const [needsRestart, setNeedsRestart] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const propsQuery = useQuery({
    queryKey: ["minecraft-properties"],
    queryFn: api.minecraftProperties,
    retry: false,
  });

  const saveMutation = useMutation({
    mutationFn: (args: { updates: Record<string, string | null>; apply: boolean }) =>
      api.updateMinecraftProperties(args.updates, args.apply),
    onSuccess: (res, args) => {
      setDrafts({});
      if (!res.ok) {
        setNeedsRestart(true);
        setNotice({
          kind: "error",
          text:
            res.compose_result?.stderr ||
            "Saved overrides, but restarting the server to apply them failed.",
        });
      } else if (args.apply) {
        setNeedsRestart(false);
        setNotice({
          kind: "ok",
          text: "Saved to compose.override.yml and restarted the Minecraft container to apply changes.",
        });
      } else {
        setNeedsRestart(true);
        setNotice({
          kind: "ok",
          text: "Saved overrides to compose.override.yml. Restart the server to apply these changes.",
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["minecraft-properties"] });
      void queryClient.invalidateQueries({ queryKey: ["minecraft"] });
      void queryClient.invalidateQueries({ queryKey: ["containers"] });
      void queryClient.invalidateQueries({ queryKey: ["compose"] });
    },
    onError: (err) => {
      setNotice({ kind: "error", text: (err as Error).message });
    },
  });

  const restartApplyMutation = useMutation({
    mutationFn: () => api.composeUp(),
    onSuccess: (res) => {
      if (res.ok) {
        setNeedsRestart(false);
        setNotice({
          kind: "ok",
          text: "Server container recreated — saved property changes are now active.",
        });
      } else {
        setNotice({
          kind: "error",
          text: res.stderr || "Failed to recreate server container.",
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["minecraft-properties"] });
      void queryClient.invalidateQueries({ queryKey: ["minecraft"] });
      void queryClient.invalidateQueries({ queryKey: ["containers"] });
      void queryClient.invalidateQueries({ queryKey: ["compose"] });
    },
    onError: (err) => {
      setNotice({ kind: "error", text: (err as Error).message });
    },
  });

  const properties = propsQuery.data?.properties ?? [];
  const editable = propsQuery.data?.editable ?? false;
  const overrideFile = propsQuery.data?.override_file ?? null;

  const dirtyKeys = Object.keys(drafts);
  const dirtyCount = dirtyKeys.length;

  const filteredProps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return properties.filter((p) => {
      if (category !== "all" && !q && p.category !== category) return false;
      if (!q) return true;
      return (
        p.key.toLowerCase().includes(q) ||
        p.property.toLowerCase().includes(q) ||
        p.label.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
      );
    });
  }, [properties, category, search]);

  if (!container) return null;

  const envEntries = Object.entries(container.env);

  const setDraft = (prop: ItzgProperty, nextValue: string | null) => {
    setNotice(null);
    setDrafts((prev) => {
      const next = { ...prev };
      // If returning to the server's currently stored value, drop from drafts.
      if (nextValue === null && prop.override_value === null) {
        delete next[prop.key];
      } else if (nextValue !== null && nextValue === prop.value) {
        delete next[prop.key];
      } else {
        next[prop.key] = nextValue;
      }
      return next;
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <SlidersHorizontal className="size-4" />
              Server properties
              {overrideFile && (
                <Badge variant="outline" className="font-mono text-[10px] font-normal">
                  {overrideFile}
                </Badge>
              )}
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              Managed via{" "}
              <a
                href="https://docker-minecraft-server.readthedocs.io/en/latest/configuration/server-properties/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-foreground"
              >
                itzg/minecraft-server environment variables
                <ExternalLink className="size-3" />
              </a>
              .{" "}
              {editable
                ? "Edits are stored in a Compose override file and applied by recreating the server container."
                : "Configure COMPOSE_DIR to enable editing and applying environment overrides from Masafumi."}
            </p>
          </div>

          {editable && dirtyCount > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary" className="text-xs">
                {dirtyCount} unsaved {dirtyCount === 1 ? "change" : "changes"}
              </Badge>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saveMutation.isPending}
                onClick={() => {
                  setDrafts({});
                  setNotice(null);
                }}
              >
                Discard
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saveMutation.isPending}
                onClick={() => saveMutation.mutate({ updates: drafts, apply: false })}
              >
                <Save /> Save
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={saveMutation.isPending}
                onClick={() => saveMutation.mutate({ updates: drafts, apply: true })}
              >
                <RotateCw className={cn(saveMutation.isPending && "animate-spin")} />{" "}
                {saveMutation.isPending ? "Restarting…" : "Save & Restart"}
              </Button>
            </div>
          )}
        </div>

        {/* Category tabs + search */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {CATEGORIES.map((cat) => {
              const active = category === cat.id && !search.trim();
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setCategory(cat.id);
                    setSearch("");
                  }}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                    active
                      ? "border-border bg-accent text-foreground shadow-xs"
                      : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
          <div className="relative ml-auto w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search properties…"
              aria-label="Search server properties"
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {editable && (dirtyCount > 0 || needsRestart) && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200"
          >
            <span className="flex items-center gap-2">
              <TriangleAlert className="size-4 shrink-0" />
              {dirtyCount > 0 ? (
                <span>
                  <strong>Restart required to apply changes.</strong> Use{" "}
                  <span className="font-semibold">Save &amp; Restart</span> (or save now and restart
                  the server later) for updated environment variables to take effect.
                </span>
              ) : (
                <span>
                  <strong>Server restart required.</strong> Saved overrides in{" "}
                  <span className="font-mono">{overrideFile ?? "compose.override.yml"}</span>{" "}
                  won&apos;t take effect until the server container is restarted/recreated.
                </span>
              )}
            </span>
            {dirtyCount === 0 && needsRestart && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 border-amber-500/50 bg-background/80 text-xs"
                disabled={restartApplyMutation.isPending}
                onClick={() => restartApplyMutation.mutate()}
              >
                <RotateCw className={cn("size-3.5", restartApplyMutation.isPending && "animate-spin")} />
                {restartApplyMutation.isPending ? "Restarting…" : "Restart to Apply"}
              </Button>
            )}
          </div>
        )}

        {notice && (
          <div
            role={notice.kind === "error" ? "alert" : "status"}
            className={cn(
              "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
              notice.kind === "error"
                ? "border-destructive/40 bg-destructive/10 text-destructive"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
            )}
          >
            {notice.kind === "error" ? (
              <TriangleAlert className="size-4 shrink-0" />
            ) : (
              <Check className="size-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        {propsQuery.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : propsQuery.error ? (
          <p role="alert" className="text-xs text-destructive">
            {(propsQuery.error as Error).message}
          </p>
        ) : filteredProps.length === 0 ? (
          <p className="text-sm text-muted-foreground">No server properties match your search.</p>
        ) : (
          <div className="divide-y divide-border/60 rounded-lg border border-border/80">
            {filteredProps.map((prop) => {
              const hasDraft = Object.prototype.hasOwnProperty.call(drafts, prop.key);
              const draftVal = hasDraft ? drafts[prop.key] : undefined;
              const currentVal = hasDraft
                ? draftVal === null
                  ? prop.default_value
                  : (draftVal ?? "")
                : effectiveDisplay(prop);
              const isOverridden =
                (hasDraft && draftVal !== null) || (!hasDraft && prop.override_value !== null);

              return (
                <div
                  key={prop.key}
                  className={cn(
                    "flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4",
                    hasDraft && "bg-amber-500/[0.06]",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">{prop.label}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {prop.key}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground/70">
                        ({prop.property})
                      </span>
                      {isOverridden && (
                        <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                          override
                        </Badge>
                      )}
                      {hasDraft && (
                        <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          ● modified
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">{prop.description}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {prop.kind === "boolean" ? (
                      <div
                        role="group"
                        aria-label={prop.label}
                        className="inline-grid grid-cols-2 rounded-md border border-border bg-muted p-0.5"
                      >
                        {(["true", "false"] as const).map((choice) => {
                          const active =
                            normalizeBool(currentVal, prop.default_value) === (choice === "true");
                          return (
                            <button
                              key={choice}
                              type="button"
                              disabled={!editable}
                              onClick={() => setDraft(prop, choice)}
                              className={cn(
                                "rounded px-2.5 py-1 text-xs font-medium capitalize transition-colors disabled:opacity-50",
                                active
                                  ? "bg-card text-foreground shadow-xs"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {choice}
                            </button>
                          );
                        })}
                      </div>
                    ) : prop.kind === "enum" ? (
                      <select
                        aria-label={prop.label}
                        disabled={!editable}
                        value={
                          prop.options.find(
                            (o) => o.toLowerCase() === currentVal.trim().toLowerCase(),
                          ) ?? currentVal
                        }
                        onChange={(e) => setDraft(prop, e.target.value)}
                        className="h-8 min-w-[170px] rounded-md border border-input bg-background px-2.5 font-mono text-xs text-foreground shadow-xs focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
                      >
                        {!prop.options.some(
                          (o) => o.toLowerCase() === currentVal.trim().toLowerCase(),
                        ) && (
                          <option value={currentVal}>{currentVal}</option>
                        )}
                        {prop.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : prop.kind === "integer" ? (
                      <Input
                        type="number"
                        aria-label={prop.label}
                        disabled={!editable}
                        min={prop.min ?? undefined}
                        max={prop.max ?? undefined}
                        value={currentVal}
                        onChange={(e) => setDraft(prop, e.target.value)}
                        className="h-8 w-32 font-mono text-xs"
                      />
                    ) : (
                      <Input
                        type="text"
                        aria-label={prop.label}
                        disabled={!editable}
                        value={currentVal}
                        placeholder={prop.default_value || "(unset)"}
                        onChange={(e) => setDraft(prop, e.target.value)}
                        className="h-8 w-56 font-mono text-xs sm:w-64"
                      />
                    )}

                    {editable && (hasDraft || prop.override_value !== null) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground hover:text-foreground"
                        title={
                          hasDraft
                            ? "Revert unsaved change"
                            : "Remove Masafumi override (use base compose/default)"
                        }
                        onClick={() => {
                          if (hasDraft) {
                            setDrafts((prev) => {
                              const next = { ...prev };
                              delete next[prop.key];
                              return next;
                            });
                          } else {
                            setDraft(prop, null);
                          }
                        }}
                      >
                        <RotateCcw className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <Separator />

        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
            All environment variables
            <span className="text-xs font-normal text-muted-foreground">({envEntries.length})</span>
          </summary>
          <dl className="mt-3 space-y-1.5">
            {envEntries.map(([key, value]) => (
              <div key={key} className="flex items-baseline justify-between gap-4 font-mono text-xs">
                <dt className="shrink-0 text-muted-foreground">{key}</dt>
                <dd className="flex items-center gap-2 break-all text-right">
                  {value === SECRET_VALUE && (
                    <Badge variant="outline" className="shrink-0 font-sans text-[10px]">
                      not shown
                    </Badge>
                  )}
                  <span>{value}</span>
                </dd>
              </div>
            ))}
          </dl>
        </details>

        {container.mounts.length > 0 && (
          <>
            <Separator />
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-medium">
                <HardDrive className="size-4" /> Mounts
              </h3>
              <ul className="mt-2 space-y-1.5 text-xs">
                {container.mounts.map((mount, i) => (
                  <li key={`${mount.destination}-${i}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <Badge variant="secondary" className="font-mono text-[10px]">
                      {mount.typ}
                      {mount.name ? ` · ${mount.name}` : ""}
                    </Badge>
                    <span className="font-mono">{mount.destination}</span>
                    <span className="text-muted-foreground">←</span>
                    <span className="break-all font-mono text-muted-foreground">{mount.source}</span>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
