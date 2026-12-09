# Publish a shared warehouse workspace

Use this setup to host a copy that employees can open on phones and computers. To join an existing workspace, use your team's private link. To run an independent copy on one computer, follow [Start on another computer](README.md#start-on-another-computer).

## First deployment

From the cloned project folder, with Node.js and Git installed, run the following commands. Wrangler is installed with the project. [Cloudflare Wrangler commands](https://developers.cloudflare.com/workers/wrangler/commands/)

```sh
npm ci
npx wrangler login
npm run publish:cloud
```

Choose the intended Cloudflare account when Wrangler opens the sign-in page. Enable the account's `workers.dev` subdomain in the Cloudflare dashboard if Wrangler requests it. The script creates a Worker and D1 database for this installation, applies the checked-in migrations, and configures a shared access link. It writes the link to `cloudflare-private/warehouse-links.md`. Open that link and verify you can reach **每日订单** and **库存**. Treat the link as a password because anyone with the complete link can access the workspace.

On iPhone, open the workspace link in Safari and choose **Share → Add to Home Screen**.

## Update the same deployment

Use the same project folder so the script can find its saved deployment settings and shared link. Run the following from that folder.

```sh
git pull --ff-only
npm ci
npm run publish:cloud
```

The script reuses the assigned Worker and D1 database. It applies pending migrations before deploying the new build. Keep `cloudflare-private/` and the generated `wrangler.jsonc` with your private deployment records. The repository provides `wrangler.example.jsonc` as a template.

## Bringing over past order records

On the old computer or workspace, open **每日记录 → 导出历史备份**. Open the new shared link and import the backup in **每日记录**. This imports the recorded orders for lookup and sales history. For a saved worksheet that is still queued for the same workspace, reconnect and use **每日记录 → 同步本机记录**.
