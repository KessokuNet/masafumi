import { Container } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StateBadge } from "@/components/state-badge";
import type { ContainerSummary } from "@/lib/api";
import { cn } from "@/lib/utils";

export function ContainersPanel({
  containers,
  selectedId,
  onSelect,
}: {
  containers: ContainerSummary[] | undefined;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Container className="size-4" />
          Containers on this host
        </CardTitle>
      </CardHeader>
      <CardContent>
        {containers === undefined ? (
          <p className="text-sm text-muted-foreground">Loading containers…</p>
        ) : containers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No containers yet. Bring the stack up from the Compose panel above, or create the
            server with the command in the hint above.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="pb-2 pr-4 font-medium">Name</th>
                  <th className="pb-2 pr-4 font-medium">Image</th>
                  <th className="pb-2 pr-4 font-medium">State</th>
                  <th className="pb-2 pr-4 font-medium">Status</th>
                  <th className="pb-2 pr-4 font-medium">Ports</th>
                  <th className="pb-2 font-medium">ID</th>
                </tr>
              </thead>
              <tbody>
                {containers.map((c) => (
                  <tr
                    key={c.id}
                    onClick={() => onSelect(c.id)}
                    className={cn(
                      "cursor-pointer border-b border-border/60 last:border-0 hover:bg-accent/60",
                      c.id === selectedId && "bg-accent",
                    )}
                  >
                    <td className="py-2.5 pr-4">
                      <span className="inline-flex items-center gap-2 font-medium">
                        {c.name}
                        {c.is_minecraft && (
                          <Badge variant="success" className="text-[10px]">
                            Minecraft
                          </Badge>
                        )}
                        {c.is_sidecar && (
                          <Badge variant="outline" className="text-[10px]">
                            Sidecar
                          </Badge>
                        )}
                        {c.compose_service && (
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {c.compose_project ? `${c.compose_project}/` : ""}
                            {c.compose_service}
                          </Badge>
                        )}
                      </span>
                    </td>
                    <td className="max-w-56 truncate py-2.5 pr-4 font-mono text-xs text-muted-foreground" title={c.image}>
                      {c.image.replace("docker.io/", "")}
                    </td>
                    <td className="py-2.5 pr-4">
                      <StateBadge state={c.state} />
                    </td>
                    <td className="py-2.5 pr-4 text-xs text-muted-foreground">{c.status}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-muted-foreground">
                      {c.ports.length
                        ? c.ports.map((p) => `${p.host_port ?? "?"}:${p.container_port}`).join(" ")
                        : "—"}
                    </td>
                    <td className="py-2.5 font-mono text-xs text-muted-foreground">{c.short_id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">Select a row to view its status and console above.</p>
      </CardContent>
    </Card>
  );
}
