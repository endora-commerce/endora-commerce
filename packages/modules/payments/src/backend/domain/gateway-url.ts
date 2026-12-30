/** Whether an address an adapter answered is a web page a buyer's browser can be sent to again. */
export function isGatewayUrl(url: string): boolean {
  try {
    return ['https:', 'http:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}
