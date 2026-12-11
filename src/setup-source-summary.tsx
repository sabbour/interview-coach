import type { SetupSourceSummary } from '../desktop/setup-chat';

export type PacketSourceStatus = {
  id?: string;
  name: string;
  includedChars: number;
  omittedChars: number;
  extractionTruncated?: boolean;
  status?: 'analyzed' | 'retrieval' | 'partial' | 'failed' | 'timed_out' | 'duplicate' | 'limit' | 'empty';
  reason?: string;
  omission?: 'duplicate' | 'packet_limit' | 'empty' | 'budget';
};

const omissionLabels = {
  duplicate: 'duplicate file',
  packet_limit: '10-packet limit',
  empty: 'no readable text',
  budget: 'text limit',
};

const statusLabels = {
  analyzed: 'analyzed',
  retrieval: 'reading',
  partial: 'partial',
  failed: 'failed',
  timed_out: 'timed out',
  duplicate: 'duplicate',
  limit: 'packet limit',
  empty: 'no readable text',
};

// Every packet row ends with one final status once the setup turn returns.
export function finalizePacketSources(
  packets: readonly PacketSourceStatus[],
  statuses: SetupSourceSummary['packetStatuses'],
): PacketSourceStatus[] {
  return packets.map((source) => {
    const final = statuses?.find(({ id }) => id === source.id);
    if (final) return { ...source, status: final.status, reason: final.reason };
    return source.status === 'retrieval'
      ? { ...source, status: 'failed', reason: 'No result came back for this file.' }
      : source;
  });
}

export function SetupSourceSummaryRows({ sources, packets }: {
  sources?: SetupSourceSummary;
  packets?: readonly PacketSourceStatus[];
}) {
  if (!packets?.length && !sources?.packetNames.length) return null;

  return (
    <div className="setup-sources" aria-label="Setup sources">
      {packets?.length ? packets.map((packet, index) => (
        <span className="setup-source setup-source--packet" key={index}>
          Packet: {packet.name}
          {packet.status
            ? ` — ${statusLabels[packet.status]}${packet.reason ? `: ${packet.reason}` : ''}`
            : packet.omission
            ? ` — omitted (${omissionLabels[packet.omission]})`
            : ` — ${packet.includedChars.toLocaleString()} characters used${packet.omittedChars
              ? `, ${packet.omittedChars.toLocaleString()} omitted` : ''}${packet.extractionTruncated
              ? '; file extraction reached its limit' : ''}`}
        </span>
      )) : sources?.packetNames.map((name) => (
        <span className="setup-source setup-source--packet" key={`packet-${name}`}>
          Packet: {name}
        </span>
      ))}
    </div>
  );
}
