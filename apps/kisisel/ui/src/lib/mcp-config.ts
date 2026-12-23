// MCP istemci yapılandırma metinleri (ayarlarda kopyalanmak üzere gösterilir). Komut ve yollar sunucudan
// gelir (bu bilgisayardaki Node ve uygulama yolu); kabuk için güvenli tırnaklanır.
import type { McpInfo } from './api.ts';

/** POSIX kabuğu için tek tırnaklı; boşluk ve özel karakter içermeyen değer olduğu gibi kalır. */
export function shellQuote(v: string): string {
  return /^[\w@%+=:,./-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`;
}

/** Claude Desktop `claude_desktop_config.json` parçası (stdio). */
export function desktopConfig(info: McpInfo): string {
  return JSON.stringify(
    { mcpServers: { 'eda-hukuk': { command: info.stdio.command, args: info.stdio.args } } },
    null,
    2,
  );
}

/** Claude Code (stdio): `claude mcp add eda-hukuk -- <node> <main.ts> --mcp`. */
export function claudeCodeStdio(info: McpInfo): string {
  return ['claude mcp add eda-hukuk --', info.stdio.command, ...info.stdio.args]
    .map((p, i) => (i === 0 ? p : shellQuote(p)))
    .join(' ');
}

/** Claude Code (HTTP, uygulama açıkken): anahtar başlıkla gider. */
export function claudeCodeHttp(info: McpInfo): string {
  return `claude mcp add --transport http eda-hukuk ${info.url} --header ${shellQuote(`Authorization: Bearer ${info.anahtar}`)}`;
}
