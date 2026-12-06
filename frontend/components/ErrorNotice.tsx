/** Keep diagnostics available without allowing a provider's raw response to fill the conversation. */
export function ErrorNotice({ message }: { message: string }) {
  if (!message) return null;
  const officialOnly = /only allows Codex official clients/i.test(message);
  if (message.length <= 240 && !officialOnly) return <p className="error" role="alert">{message}</p>;
  const rejected = /403|forbidden/i.test(message);
  return <aside className="error error-notice" role="alert">
    <p>{officialOnly ? '模型服务仅允许 Codex 官方客户端，拒绝了当前连接（403）。请在 Client 使用 App 直连；若 App 内发送也失败，请保留错误详情并联系模型服务方。' : rejected ? '模型服务拒绝了请求（403）。请检查本机 Codex 的模型服务配置。' : '本次操作遇到错误，请查看详细信息。'}</p>
    <details><summary>查看错误详情</summary><pre>{message}</pre></details>
  </aside>;
}
