import http from 'node:http';
// a stand-in for a provider's payment page: Pay reports the amount to the shop and sends the buyer back
http.createServer(async (q, r) => {
  const u = new URL(q.url, 'http://x'); const g = (k) => u.searchParams.get(k);
  if (u.pathname === '/done') {
    const res = await fetch('http://127.0.0.1:3900/api/v1/auth/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.com', password: 'Trial-pass-2027' }) });
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const p = await fetch('http://127.0.0.1:3900/api/v1/payments/receive', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ paymentId: g('payment'), outcome: 'success', amount: Number(g('amount')), currency: g('currency'), externalReference: 'page-' + g('payment').slice(0, 8) }) });
    console.log('receive', p.status); r.writeHead(302, { location: `http://localhost:3000/checkout/return?id=${g('order')}&outcome=returned` }); return r.end();
  }
  r.writeHead(200, { 'content-type': 'text/html' }); r.end(`<h1>Trial payment page</h1><p>${g('amount')} ${g('currency')}</p><a id=pay href="/done?${u.searchParams}">Pay</a>`);
}).listen(4800, '127.0.0.1');
