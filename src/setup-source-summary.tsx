import type { SetupSourceSummary } from '../desktop/setup-chat';

export function SetupSourceSummaryRows({ sources }: { sources: SetupSourceSummary }) {
  if (sources.packetNames.length === 0) return null;

  return (
    <div className="setup-sources" aria-label="Setup sources">
      {sources.packetNames.map((name) => (
        <span className="setup-source setup-source--packet" key={`packet-${name}`}>
          Packet: {name}
        </span>
      ))}
    </div>
  );
}
