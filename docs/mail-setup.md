# Set up outbound email

Use the bundled Resend provider for sign-in links, confirmations, and form notifications.

## Production

1. In Resend, add the domain you want to send from. Publish the DNS records Resend supplies and wait for the provider to show the domain as verified.
2. Create a sending-only key scoped to that domain. On the production site, save it in **Access Tokens** as **Mail — Resend API**. The email provider's **Connect Resend** form saves the same credential.
3. In **Email**, select Resend for transactional mail and save a From address on the verified domain. Check that test mode is off.
4. In **Email → Overview**, use **Send test email** with an inbox you control. Check Resend for delivery and confirm that the message reaches the inbox. Provider acceptance confirms handoff to Resend.
5. Request a sign-in link and a confirmation for a test account. Submit a test form with mail notifications enabled. Check each delivery and verify that links open the production site.

## Local development

A site running in local mode can use the built-in console mailer with no credentials. Request a sign-in link for a local test member and check the development server log for the generated message and local URL. This exercises message generation without sending it over the network.

For an inbox delivery test, configure Resend on the local site with a separate sending-only key and a development sender on a verified domain. Use an inbox you control and follow the production verification steps against the local site. Each installation has its own credential store.
