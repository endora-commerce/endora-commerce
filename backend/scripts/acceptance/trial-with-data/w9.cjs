const {run}=require('./w2.cjs');const [,,lang,w]=process.argv;const B='http://localhost:3000/'+lang;(async()=>{await run(lang,+w,async({p,c,log,shot})=>{
await p.goto(B+'/login');await p.getByRole('button',{name:/Akceptuj|Accept/}).first().click({timeout:3000}).catch(()=>{});
await p.fill('input[type=email]','gamma@example.com');await p.fill('input[type=password]','Buyer-pass-2027');await p.locator('form').filter({has:p.locator('input[type=password]')}).locator('button[type=submit]').click();await p.waitForURL(/account/);
if(lang==='en'){await p.goto(B+'/checkout');await p.locator('input[name=billingSameAsShipping]').uncheck();await p.getByText('Registered address').first().click();await shot('r-registered');}
else{await p.goto(B+'/checkout');await p.locator('input[name=billingSameAsShipping]').uncheck();await p.getByText('Adres siedziby').first().click();await shot('r-registered');await p.getByText(/Płatność online/).first().click();await p.getByRole('button',{name:/Złóż zamówienie/}).click();await p.waitForURL(/4800/);log('placed');}
await p.goto(B);await p.waitForTimeout(6000);await c.setOffline(true);await p.goto(B+'/orders').catch(()=>{});await p.waitForTimeout(800);await shot('r-offline');log('offline: '+(await p.locator('body').innerText()).slice(0,200).replace(/\n+/g,' / '));
})})()
