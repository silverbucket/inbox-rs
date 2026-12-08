# Inbox RS – Privacy Policy

Last updated: December 8, 2026

This policy covers the Inbox RS web app at https://inbox.5apps.com, its Chrome and Firefox extensions, and its Thunderbird add-on. Inbox RS is open source and runs on your device. It does not require an Inbox RS account or use an Inbox RS database for your saved content.

## Your content and storage provider

Inbox RS stores the items you create or choose to save, including URLs, titles, notes, selected text, the text of saved articles, images, files, audio, email text, and organizational settings. The web app can keep data locally for offline use and sync it directly with the remoteStorage provider you connect. The extensions send saved items directly to that provider.

Your provider receives your saved content and connection requests. Authorization takes place with the provider; Inbox RS stores an access token and connection details on your device rather than asking for your storage password. Data is not end-to-end encrypted by Inbox RS, so your storage provider can access stored content. Use a provider you trust and HTTPS for connections.

## Browser and email access

The browser extension reads page metadata to support capture and saves content when you use its popup or context-menu actions. When you save a page that contains an article, the extension also reads the page's text and stores a text copy of the article with the bookmark, in your storage and nowhere else, so you can read it after the page changes or goes away. If the page does not read as an article, its text is kept only when you ask for it in the popup. Pages you do not save are not read for this. Turn it off with "Keep the text of saved articles" in the web app's link settings, synced to the same storage account. The extension does not automatically upload your browsing history. Saving an image may fetch the image from its original host.

The Thunderbird add-on reads the displayed message to prepare its save popup. When you click Save to Inbox, it sends the subject, sender, text body, message reference, and any note you entered to your chosen storage. It does not automatically import your mailbox or save message attachments.

To suggest the tags you already use, the extension, the Thunderbird add-on and the quick capture app read your saved items from your storage when they open, and keep the tag names (not the items) on your device. Disconnecting removes them.

## Link previews and external content

When link previews are enabled (the default for the browser extension), Inbox RS sends a saved page URL to a Sockethub relay to retrieve metadata. The default relay is https://sockethub.silverbucket.net/sockethub-http. In the browser extension, Save Page uses this default relay; it removes fragments and embedded HTTP credentials first, but the URL path and query can still contain personal information. Disable link previews in the web app's link-preview setting, synced to the same storage account, to disable these lookups in the extension. In the web app, a web address written on a line of its own in a note, todo, voice note or a saved link's note is looked up the same way to show a preview under it; the part after `#` is removed first, addresses containing a username or password are never sent, and the text of saved emails is never looked up. These previews are kept in that browser only and follow the same setting.

A link saved without the browser extension (typed or pasted into the web app, shared from a phone, or saved from the extension's right-click menu) is only an address. While "Keep the text of saved articles" and link previews are both on, the web app sends that address to the Sockethub relay, which reads the page and returns the article's text (the part after `#` is removed first, and addresses containing a username or password are never sent); the web app stores the text with the bookmark in your storage. This happens when you save the link in the web app, for links from the last 30 days while the web app is open, and when you ask for it from a card or from the link settings. When the relay cannot read the page, it asks the Internet Archive's Wayback Machine (archive.org) for an archived copy, so archive.org then receives the address too. The relay sends no cookies and does not sign in anywhere, so it only sees what the page shows a visitor who is not logged in. Turn either setting off to stop these requests.

The web app also supports a custom Sockethub endpoint. The relay contacts the target website, and preview images or favicons may be fetched from external hosts. These services receive the requested URLs and ordinary network information such as IP addresses. Their logging and retention are controlled by their operators.

## Optional calendars and audio transcription

If you connect a CalDAV calendar in the web app, calendar requests pass through the Sockethub relay saved with that account. The relay receives the calendar server address, username, app password, and calendar data needed for the request, and forwards requests to your calendar provider. The calendar server address, username, relay address, and calendar names are saved to your remoteStorage so your other devices show the same accounts. The app password is stored locally on each device and is never synced through remoteStorage. You can remove the calendar account in settings and revoke its app password at your provider.

Audio transcription runs locally on your device using downloaded model files. Audio is not sent to an external transcription service. Audio and resulting text you save can still be stored with your chosen remoteStorage provider.

## Local data, hosting, and analytics

Inbox RS uses browser storage and caches for content, drafts, preferences, connection tokens, calendar credentials, and offline app assets. Other people with access to your device or browser profile may be able to access this information. Inbox RS does not include advertising trackers or analytics telemetry and does not sell your content.

The web host, storage provider, relay, and any external hosts contacted can receive ordinary network request information. This policy does not promise that those operators keep no logs; their own policies and retention practices apply.

## Your choices and deletion

You can disable link previews, disconnect storage, remove calendar accounts, and revoke authorization at your provider. Disconnecting or uninstalling does not delete previously saved items from your remoteStorage server. Delete items in Inbox RS while connected, or manage data directly with your provider. Clear the web app's site data or the extension's local data to remove device-local copies and credentials. Provider backups and server logs remain subject to that operator's retention practices.

## Changes and contact

Updates to this policy will be published here with a revised date. For privacy questions, contact the maintainer through https://github.com/silverbucket/inbox-rs. Do not include private content or credentials in public issues.
