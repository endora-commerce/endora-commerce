const {run}=require('./w2.cjs');const I=require('./ids.json');const B='http://localhost:3002';const [,,lang,w]=process.argv;(async()=>{await run(lang,+w,async({p,log,shot})=>{
await p.goto(B+'/');await p.waitForTimeout(1500);await p.fill('input[type=email]','admin@example.com');await p.fill('input[type=password]','Trial-pass-2027');await p.locator('button[type=submit]').click();await p.waitForTimeout(3000);
for(const k of ['open','hg','low']){await p.goto(B+'/orders/'+I[k]);await p.waitForTimeout(1200);await p.getByRole('tab',{name:/Płatności|Payment/}).first().click();await p.waitForTimeout(1200);await shot('t-'+k);
const b=p.getByRole('button',{name:/Zamknij płatność|Close (the )?payment|Zamknij|Close/});log(k+' '+(await b.allTextContents()).join('|'));
if(k==='open'&&await b.count()){await b.first().click();await p.waitForTimeout(800);await shot('t-open-dialog');log((await p.locator('[role=dialog],[role=alertdialog]').allTextContents()).join(' | ').slice(0,500))}}
})})()
