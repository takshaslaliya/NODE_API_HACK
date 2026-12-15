# SplitEase background WhatsApp capture

Deploy the server before updating the mobile app. Back up MySQL and the existing
private server directory first. Extract the new archive into the application
directory outside the public web root. Preserve the existing server environment,
including JWT_SECRET, DB_NAME and database credentials. Preserve wa_sessions
and wa_media on persistent, writable storage. Keep both directories private.
Use Node 24 and run `npm ci --omit=dev`. The database account needs permission
to create the archive tables. Existing data does not require a reset.

Run exactly one continuously resident server process. A hosting plan that
stops idle apps cannot guarantee WhatsApp delivery when the phone app closes.
Ask the hosting provider for an always-on single process or use a VPS.
On a machine with PM2 installed, stop the previous server instance, run
`pm2 start ecosystem.config.cjs`, configure PM2 startup for that service account,
then run `pm2 save`. Configure TLS and the existing API domain to proxy to the
server port. Do not also start a Passenger or second PM2 instance for the same
credentials. Configure automatic restart after reboot.

## Acceptance check

1. Confirm the linked device in WhatsApp and the connected banner in SplitEase.
2. Close SplitEase and leave it closed longer than the hosting idle timeout.
3. From a consenting second account send a unique test text, then use Delete
   for everyone. Before reopening SplitEase, verify the database record in
   a private MySQL session using a parameterized query with the test user ID.

       SELECT is_deleted, deleted_at FROM wa_messages
       WHERE user_id = ? AND text = ? ORDER BY id DESC LIMIT 1

4. Expect is_deleted = 1. Reopen SplitEase and check the Deleted tab.
5. Restart the server, wait for the linked session to connect, and repeat
   without opening the app. A logged-out device needs to be linked again.

The server cannot recreate original text or media that WhatsApp never delivered.
Pending deletion markers are reconciled with later deliveries and cleaned up at
startup after 30 days. Old incorrect expense totals are not rewritten.
Outstanding OTPs issued by the previous server must be requested again.

Configure IMGBB_API_KEY in the private server environment for image uploads.
