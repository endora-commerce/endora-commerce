const {run}=require('./w2.cjs');const I=require('./ids.json');const [,,lang,w]=process.argv;const B='http://localhost:3000/'+lang;(async()=>{await run(lang,+w,async({p,c,log,shot})=>{
await p.goto(B+'/login');await p.getByRole('button',{name:/Akceptuj|Accept/}).first().click({timeout:3000}).catch(()=>{});
await p.fill('input[type=email]','gamma@example.com');await p.fill('input[type=password]','Buyer-pass-2027');await p.locator('form').filter({has:p.locator('input[type=password]')}).locator('button[type=submit]').click();await p.waitForURL(/account/);
await p.goto(B+'/p/demo-gloves-0182');await p.getByRole('button',{name:/Dodaj do koszyka|Add to cart/}).first().click();await p.waitForTimeout(2000);
await p.goto(B+'/checkout');await p.locator('input[name=billingSameAsShipping]').uncheck();await p.waitForTimeout(600);log('billing options '+(await p.locator('select option, input[name=billingMode]').evaluateAll(a=>a.map(x=>(x.closest('label')?.textContent||x.textContent).trim().slice(0,90)))).join(' | '));await shot('r-registered');
const reg=p.locator('input[value=registered]');if(await reg.count()){await reg.check();await shot('r-registered');log('REGISTERED '+(await reg.evaluate(x=>x.closest('label').textContent)));if(lang==='pl'){await p.getByText(/Płatność online/).first().click();await p.getByRole('button',{name:/Złóż zamówienie/}).click();await p.waitForURL(/4800/);log('placed '+p.url().slice(0,70));}}else log('NOT OFFERED');
// complaint with a file, refused for a missing reason
const sub=await c.newPage();
await p.goto(B+'/orders');const id=(await p.locator('a[href*="/orders/"]').evaluateAll(a=>a.map(x=>x.getAttribute('href')))).find(h=>/[0-9a-f-]{36}$/.test(h)).split('/').pop();
await p.goto(B+'/returns/new?orderId='+I.complete+'&kind=complaint');await p.waitForTimeout(600);log(p.url()+' files '+await p.locator('input[type=file]').count());
await p.evaluate(()=>document.querySelectorAll('form').forEach(f=>f.noValidate=true));await p.locator('input[type=checkbox][name^=include]').first().check();for(const f of await p.locator('input[type=file]').all())await f.setInputFiles(process.env.S+'/x.png');
await p.getByRole('button',{name:/Wyślij|Submit/}).first().click();await p.waitForTimeout(3000);log(p.url().slice(0,160));await shot('r-kept');log((await p.getByText(/załącz|attached/i).allTextContents()).join(' | ').slice(0,300));
// offline
await p.goto(B);await p.waitForTimeout(6000);log('sw '+await p.evaluate(async()=>{const r=await navigator.serviceWorker.getRegistrations();return r.map(x=>(x.active||x.waiting||x.installing)?.scriptURL).join()+' caches '+(await caches.keys()).join()}));
await c.setOffline(true);await p.goto(B+'/catalog').catch(e=>log('offline '+e.message.slice(0,80)));await p.waitForTimeout(800);log('offline: '+(await p.locator('body').innerText()).slice(0,160).replace(/\n+/g,' / '));
})})()
