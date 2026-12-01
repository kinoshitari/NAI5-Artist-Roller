type Part = { type: string; text?: string };
type OutputItem = { type: string; summary?: Part[] };
interface Packet {
  type?: string;
  output_index?: number;
  summary_index?: number;
  delta?: string;
  text?: string;
  part?: Part;
  item?: OutputItem;
  response?: { output?: OutputItem[] };
  output?: OutputItem[];
}

export function responseSummaryReader(publish: (text: string) => void) {
  const sections: { output: number; part: number; text: string }[] = [];
  let published = "";
  function write(output: number, part: number, text: unknown, append = false) {
    if (typeof text !== "string" || !text) return;
    const section = sections.find(
      (entry) => entry.output === output && entry.part === part,
    );
    if (section) section.text = append ? section.text + text : text;
    else sections.push({ output, part, text });
  }
  function readItem(item: OutputItem | undefined, output: number) {
    if (item?.type !== "reasoning" || !Array.isArray(item.summary)) return;
    item.summary.forEach((part, index) => {
      if (part?.type === "summary_text") write(output, index, part.text);
    });
  }
  return (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const packet = value as Packet;
    const output = packet.output_index ?? 0;
    const part = packet.summary_index ?? 0;
    switch (packet.type) {
      case "response.reasoning_summary_text.delta":
        write(output, part, packet.delta, true);
        break;
      case "response.reasoning_summary_text.done":
        write(output, part, packet.text);
        break;
      case "response.reasoning_summary_part.added":
      case "response.reasoning_summary_part.done":
        if (packet.part?.type === "summary_text")
          write(output, part, packet.part.text);
        break;
      case "response.output_item.added":
      case "response.output_item.done":
        readItem(packet.item, output);
        break;
      default: {
        const items = packet.response?.output ?? packet.output;
        if (!Array.isArray(items)) return;
        items.forEach(readItem);
      }
    }
    const summary = sections
      .sort((left, right) => left.output - right.output || left.part - right.part)
      .map((section) => section.text)
      .join("\n\n");
    if (summary !== published && summary.trim()) {
      published = summary;
      publish(summary);
    }
  };
}
