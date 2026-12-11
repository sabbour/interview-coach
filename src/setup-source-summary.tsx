import type { SetupSourceSummary } from '../desktop/setup-chat';

export type PacketSourceStatus = {
  id?: string;
  name: string;
  includedChars: number;
  omittedChars: number;
  extractionTruncated?: boolean;
  status?: 'analyzed' | 'retrieval' | 'partial' | 'failed' | 'duplicate' | 'limit' | 'empty';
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
  retrieval: 'retrieval queued',
  partial: 'partial',
  failed: 'failed',
  duplicate: 'duplicate',
  limit: 'packet limit',
  empty: 'no readable text',
};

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
