import { useQuery } from "@tanstack/react-query";
import { fetchHostStats } from "../api";

function fmtBytes(n: number): string {
  if (!n) return "0";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

// HostStrip shows CPU/mem the container can see. Inside a container these are
// the cgroup-limited numbers, not the physical host (see docs/DEPLOYMENT.md).
export default function HostStrip() {
  const { data } = useQuery({
    queryKey: ["host-stats"],
    queryFn: fetchHostStats,
    refetchInterval: 3_000,
  });

  if (!data || !data.available) return null;

  const memPct = data.memTotalBytes
    ? (data.memUsedBytes / data.memTotalBytes) * 100
    : 0;

  return (
    <div className="grid grid-cols-3 gap-3 rounded-lg border border-zinc-800 bg-zinc-900/40 px-4 py-2 text-xs md:flex md:flex-wrap md:items-center md:gap-6">
      <Meter
        label="CPU"
        pct={data.cpuPercent}
        text={`${data.cpuPercent.toFixed(0)}%`}
        valueMinW="2.75rem"
      />
      <Meter
        label="Memory"
        pct={memPct}
        text={`${fmtBytes(data.memUsedBytes)} / ${fmtBytes(data.memTotalBytes)}`}
        valueMinW="9rem"
      />
      {!!data.diskTotalBytes && (
        <Meter
          label="Disk"
          pct={((data.diskUsedBytes ?? 0) / data.diskTotalBytes) * 100}
          text={`${fmtBytes(data.diskUsedBytes ?? 0)} / ${fmtBytes(data.diskTotalBytes)}`}
          valueMinW="9rem"
        />
      )}
      {data.numCpu > 0 && (
        <span className="hidden text-zinc-500 md:inline">
          {data.numCpu} vCPU
        </span>
      )}
    </div>
  );
}

// Meter keeps its value hugging the bar (left-aligned) while reserving a
// minimum width, so number-width changes (7% → 100%, 3.8 GB → 11.4 GB) are
// absorbed by the slack on the right and following meters never reflow.
function Meter({
  label,
  pct,
  text,
  valueMinW,
}: {
  label: string;
  pct: number;
  text: string;
  valueMinW: string;
}) {
  const clamped = Math.max(0, Math.min(100, pct));
  const color =
    clamped > 85 ? "bg-red-500" : clamped > 60 ? "bg-hive-500" : "bg-zinc-500";
  return (
    <div className="min-w-0 space-y-1 md:flex md:items-center md:gap-2 md:space-y-0">
      <span className="text-zinc-500">{label}</span>
      <div className="h-1.5 w-full shrink-0 md:w-20 overflow-hidden rounded-full bg-zinc-800">
        <div className={`h-full ${color}`} style={{ width: `${clamped}%` }} />
      </div>
      <span
        className="block truncate text-left text-[11px] tabular-nums text-zinc-300 md:min-w-[var(--value-w)] md:text-xs"
        style={{ "--value-w": valueMinW } as React.CSSProperties}
      >
        {text}
      </span>
    </div>
  );
}
