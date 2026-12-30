/** SQL on the dark console, to read. */
export function SqlBlock({ children }: { children: string }) {
  return (
    <pre className="rounded-2xl bg-console p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-[#dce6ff]">
      {children}
    </pre>
  );
}
