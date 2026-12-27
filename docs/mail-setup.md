# Set up outbound email

Use the bundled Resend provider for sign-in links, confirmations, and form notifications.

1. In Resend, add the domain you want to send from. Publish the DNS records Resend supplies and wait for the provider to show the domain as verified.
2. Create a sending-only key scoped to that domain. On the production site, save it under **Access Tokens** using the Resend mail credential. Keep the key in the site's credential store.
3. In the site's email settings, select Resend and save a From address on the verified domain.
4. Request a sign-in link for a test account you control. Confirm the event shows as delivered in Resend and verify that the message reaches the inbox and the link opens the production site. Repeat with a confirmation and a test form submission to exercise those paths.

For local development, repeat the site settings with a separate sending-only key and a development sender. Use a test account and a form notification inbox you control. Verify links point to the local server. Each installation has its own credential store.
