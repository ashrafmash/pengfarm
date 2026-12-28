# Pengfarm — Cattle Fattening Farm ERP (phone build)

برنامج إدارة مزرعة تسمين، نسخة الموبايل. يشتغل من المتصفح على التليفون، ويتثبّت على الشاشة الرئيسية، ويشتغل من غير إنترنت. البيانات كلها محفوظة على التليفون نفسه.

The same farm management program as the desktop build, rebuilt so it runs entirely in the phone's browser: no server, no installation file, no internet connection needed after the first load.

**Version 6.3** adds four things a working cattle farm needs: cheques, attachments, batch and expiry on medicines and feed, and workers with attendance and wages.

**Open the app:** https://ashrafmash.github.io/pengfarm/

---

## Install it on an Android phone

1. Open the link above in **Chrome** on the phone.
2. Tap the **⋮** menu (top right) → **Add to Home screen** / **Install app**.
3. Open it from the home screen like any other app. It runs full screen and works with no network.

On an iPhone: open the link in **Safari** → Share → **Add to Home Screen**.

## First run

The first time you open it, the program asks you to create the owner account: your name, the farm name (it prints on vouchers and reports), an email and a password of 8 characters or more. There is no default login and no demo data — exactly like the desktop build.

You can change the password later on the **Users** screen, and switch between العربية and English from the top bar at any time.

## Where the data lives

Everything — animals, weights, feed, veterinary records, purchases, sales, cash vouchers, the whole ledger — is stored in a database **on this phone only**, inside the browser's storage for this site.

- Nothing is sent anywhere. There is no server and no account in the cloud.
- Clearing the browser's site data (or "Clear browsing data" → cookies and site data) **deletes the farm's records**. So does uninstalling the app after choosing to remove its data.
- It does **not** sync with the desktop version. The phone keeps its own books; the PC keeps its own.

## Backup — do this regularly

**Settings → Download backup now** saves one JSON file holding every table. Keep it somewhere safe: Google Drive, email to yourself, a computer.

To put a backup back: **Settings → Restore from a backup**. It asks you to type the farm name before it erases anything, and it keeps a safety copy of what was on the phone first, which you can download again if the restore was a mistake.

This is the only way data leaves the phone. There is no automatic upload.

## What is in it

Dashboard · Animals · Weights · Feed · Veterinary · **Batches & expiry** · **Workers & wages** · Purchases · Sales · Cash & Treasury (receipt / payment / transfer vouchers with printed A5 vouchers) · **Cheques** · Cost allocation · Accounting (journal, trial balance, income statement, balance sheet, cash flow, cash-basis P&L) · Reports · Master data · Opening-balance and animal-register import · Users and roles (owner / accountant / vet) · Settings (backup, restore, print paper size, language).

## What 6.3 adds

**Cheques.** Buying animals and feed in Egypt often happens on a post-dated cheque, and a cheque is a promise, not money. An incoming cheque waits in *1030 Cheques under collection* and an outgoing one in *2010 Post-dated cheques issued*; only collection and clearance touch the bank, so the cash figures stay true. Each state that moves money posts one entry, the cheque carries the number of every entry it produced, and the screen has a due report for the next seven days plus anything already late.

**Attachments.** A photo or a file on a purchase invoice, a cash voucher, a sale, a veterinary treatment, a cheque or a payroll run — so a supplier dispute has paper behind it. A photo is shrunk in the phone before it is stored (1400 px, JPEG) so twenty invoices still fit in a backup you can move. The files live inside the database, which means they travel inside the backup file.

**Batches and expiry.** Every feed and medicine receipt can carry a batch number and an expiry date. An issue always takes the nearest expiry first, the movement records the batch it came from, a treatment shows the vial it drew from, and *Batches & expiry* lists what is expiring and what has already expired, with the money at risk.

**Workers and wages.** A register of workers on a day rate or a monthly salary, a daily attendance sheet, advances (an asset, not an expense), and a payroll run that posts **one** entry: wages to 1900 Overhead Control so the monthly cost allocation still capitalises them into the animals, advances recovered, deductions, and the net out of the chosen account. Every worker gets a printable pay slip.

Excel export and a printable PDF report on every screen. Arabic and English, right-to-left layout.

## How the phone build differs from the desktop build

| | Desktop (v6.2) | This build |
|---|---|---|
| Runs on | A PC with Node.js, `start-windows.bat` | The phone's browser, installed from a link |
| Storage | A SQLite file in the program folder | The same SQLite database, kept in the browser on the phone |
| Backup | Download / restore JSON file | Same |
| Multiple users on one machine | Yes | Yes (roles are kept), but it is one phone |
| Sync between devices | No | No |
| Printing | System print dialog | Phone print → Save as PDF |

Under the hood it is the same program: the same routes, the same accounting engine, the same voucher and costing logic. The server layer was replaced by a database that runs inside the page (SQLite compiled to WebAssembly), and the database file is saved to the phone's storage after every change.

## Licence

MIT — see [LICENSE](LICENSE). Free to use, copy and change, for any farm.

## Source

The program's source is in [`source/`](source/): the original Hono application (`source/src`), the browser layer that replaces the server (`source/src/pwa`), the database migrations, the build script and the end-to-end tests.

```
node scripts/build.mjs --base=/pengfarm/   # build into dist/
node scripts/serve.mjs --base=/pengfarm/   # serve dist/ locally
node tests/e2e.mjs                          # end-to-end test in Chrome
```

---

## بالعربي

**الرابط:** https://ashrafmash.github.io/pengfarm/

**التثبيت:** افتح الرابط في كروم على الأندرويد، وبعدين من القائمة (⋮) اختار «إضافة إلى الشاشة الرئيسية» أو «تثبيت التطبيق». البرنامج بيفتح زي أي تطبيق، وبيشتغل من غير إنترنت.

**أول تشغيل:** البرنامج بيطلب منك تعمل حساب المالك: اسمك، اسم المزرعة (بيتطبع على السندات والتقارير)، إيميل، وكلمة سر ٨ حروف أو أكتر. مفيش مستخدم أو كلمة سر جاهزة، ومفيش بيانات تجريبية.

**البيانات فين:** كل حاجة — الحيوانات والأوزان والأعلاف والبيطري والمشتريات والمبيعات والسندات والقيود — متخزنة على التليفون بس، جوه تخزين المتصفح للموقع ده. مفيش سيرفر ومفيش رفع لأي مكان. لو مسحت بيانات الموقع من المتصفح، البيانات بتتمسح.

**الجديد في ٦.٣:** الشيكات (داخلة وخارجة بحالاتها، وكل حالة بتحرك فلوس بتعمل قيد — والشيك مش نقدية لحد ما يتحصّل)، والمرفقات (صورة أو ملف على أي مستند، وبتتصغّر قبل الحفظ وبتسافر جوه النسخة الاحتياطية)، والصلاحية والتشغيلات (رقم التشغيلة وتاريخ الانتهاء على الأعلاف والأدوية، والصرف بياخد الأقرب انتهاءً الأول)، والعمال والمرتبات (حضور يومي وسلف ومسير مرتبات بقيد واحد وقسيمة راتب لكل عامل).

**النسخة الاحتياطية:** من الإعدادات ← «تنزيل نسخة احتياطية الآن» بيطلع ملف JSON فيه كل الجداول، ومعاهم المرفقات. احفظه في درايف أو على الكمبيوتر. وللرجوع: الإعدادات ← «استعادة من نسخة احتياطية»، وبيطلب منك تكتب اسم المزرعة قبل ما يمسح أي حاجة، وبياخد نسخة أمان من اللي على التليفون الأول.

**مهم:** الموبايل مش بيتزامن مع نسخة الكمبيوتر. كل واحد ليه دفاتره لوحده، والنقل بينهم بالنسخة الاحتياطية.

**الترخيص:** MIT — حر الاستخدام والتعديل لأي مزرعة.
