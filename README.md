# Warehouse Order Workspace · 订单工作台

A desktop and mobile workspace for matching order exports to shipping labels, printing production worksheets, and managing A and C warehouse stock. The current warehouse app includes the React interface, Cloudflare Worker, database migrations, PDF assets, OCR integration, and tests. [Browse the current app source](https://github.com/joshuazhangxss/sheet/tree/codex/warehouse-workspace).

## Start on another computer

If you only need to work with the **same live orders and inventory**, open the private shared link supplied by your team. On an iPhone, open it in Safari and use **Share → Add to Home Screen**.

To install an **independent copy with its own orders and stock**, install Git and Node.js 22.13 or newer. Node.js 24 LTS is a suitable choice. After installation, reopen your terminal. [Git downloads](https://git-scm.com/downloads) · [Node.js downloads](https://nodejs.org/en/download)

Run these commands in PowerShell or Command Prompt on Windows, or Terminal on macOS, from the folder where you want to keep the app.

```sh
git clone --branch codex/warehouse-workspace --single-branch https://github.com/joshuazhangxss/sheet.git sheet-warehouse
cd sheet-warehouse
npm ci
npm run dev:workspace
```

Open the full local link printed in the terminal, starting with `http://127.0.0.1:5194/open/`. Keep the terminal open while working. Press **Ctrl+C** to stop. Run `npm run dev:workspace` from the same folder to use it again. Cloudflare login is only needed to publish your own shared site.

The local database and access link live under `.wrangler/` in this checkout. Return to the same folder and browser to keep your data and drafts. On Windows, if PowerShell blocks the `npm.ps1` launcher, use Command Prompt for the commands above.

### Update the installed copy

Stop the server, then run these commands from the same parent folder you used to install the app.

```sh
cd sheet-warehouse
git pull --ff-only
npm ci
npm run dev:workspace
```

### Publish your own shared site

If phones and computers need to share orders and inventory across locations, you can publish a copy to your Cloudflare account. A new deployment starts with its own database.

After cloning the warehouse app and running `npm ci`, run these commands from the `sheet-warehouse` folder.

```sh
npx wrangler login
npm run publish:cloud
```

Open the private link written to `cloudflare-private/warehouse-links.md`. The full guide covers first-time publishing, updating the same deployment, and importing past order records. [Cloudflare setup guide](https://github.com/joshuazhangxss/sheet/blob/codex/warehouse-workspace/CLOUDFLARE-START.md).

## Daily use · 日常操作

1. Open **上传与打印** and upload the seller reports and label PDFs together, or in several rounds. Amazon and HOMA exports are supported. File names can stay as downloaded. Matched labels determine which orders are included. If a label is unmatched, search its order number to correct the match. For a small order, use **手动添加订单** to paste text or a screenshot, or enter the details directly.
2. Open **打印** and choose **打印标签＋裁剪信息条**. Labels follow upload order with the order details above each label. For a 4 × 6-inch Rollo, choose 4 × 6 paper and print at **Actual size / 100%**. To reprint individual original labels, select their rows and choose **只补打选中的标签**.
3. Choose **打印生产工作单** to download the worksheet and save the daily record. Printing checks the previous cloud worksheet for duplicate order numbers. Cancelling the warning stops the download. A repeat worksheet saved on the same device offers a new version or a reprint. **只补打，不保存** leaves that saved record in place.
4. Open **每日订单** to look up orders by date and **经营分析** to review sales trends. Saved daily order details appear on other devices using the same shared site. **清空并重新上传** starts a fresh upload batch and keeps the daily order records.
5. Use **登记库存** to add finished goods or rolls in warehouse A or C. Enter finished dimensions one side at a time. For example, `7` means 7 feet and `2.5` means 2 feet 5 inches. Roll specifications and bin locations are optional. The first saved worksheet uses matching finished stock from A, then C. **库存** lets you count, adjust, and export the current stock to Excel.

### Where data is stored

Drafts, uploaded documents and full worksheet versions are stored in the browser. The workspace database stores the shared daily order details, prior worksheet order numbers, and inventory. Each independent local installation or Cloudflare deployment has its own database. Git carries the app and its migrations between computers. If moving old orders, use **每日记录 → 导出历史备份** and import the backup into the destination workspace. Historical order imports count once and do not deduct stock.

## Build and test

```sh
npm run lint
npm run test:batch
npm run test:analytics
npm run build:cloud
npx playwright install chromium
npx playwright test --config playwright.cloud.config.ts
```

The browser tests use synthetic data in an isolated local database. The optional real-file tests accept a fixtures directory on your machine and skip without it. The exact file names and environment variables are in [the real-file test](https://github.com/joshuazhangxss/sheet/blob/codex/warehouse-workspace/tests/real-files.spec.ts), [the HOMA tests](https://github.com/joshuazhangxss/sheet/blob/codex/warehouse-workspace/tests/homa.spec.ts), and [the overlapping-report test](https://github.com/joshuazhangxss/sheet/blob/codex/warehouse-workspace/tests/overlapping-reports.spec.ts).
