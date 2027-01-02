# Classroom slides from one master deck

**Generate slides** on an event's setup page gives a room its own copy of the master Google Slides deck, with its
WhatsApp, submission and feedback QR codes and its name. At the end of the session the winners are added to the same
slides. You do this setup once, in about 10 minutes.

## Before you start

- **The master deck**, in Google Slides (not a PowerPoint file). You need to be able to edit it.
- **Which Google account?** The slides are made by the account that does the setup, in its own Drive. Each room's
  copy takes as much space as the master deck, so check that there is room. A company (Workspace) account is best.
- **A super admin** of the platform, to make the key.

## Set it up

1. On the platform, open **Platform → Classroom slides**, choose **Make a key** and copy it.
2. Open the master deck and choose **Extensions → Apps Script**.
3. Delete what is in the editor, paste everything from [`Code.gs`](Code.gs), and press **Save**.
4. Go back to the deck and reload the page. A **Classroom slides** menu appears after a few seconds.
5. Choose **Classroom slides → Set up**. Google asks for permission the first time. It is your own script, so Google
   shows "Google hasn't verified this app": choose **Advanced → Go to … → Allow**. Then choose **Set up** again.
6. Enter the address `https://niataicampcheckin.vercel.app` and the key.
7. The message lists places it could not find in the deck, if any. Click that picture or text box in the deck,
   choose **Classroom slides → Mark the selected item**, and pick what it is.
8. In Google Drive, share the folder **AI Bootcamp classroom slides** with the teachers. That covers every room's
   slides, now and later.

## On the day

1. **Before the session.** On **Event Setup → Slides**, paste the room's WhatsApp group link and feedback form link and
   press **Generate slides**. A minute or two later, **Open slides** appears. Present from there. The award slides say
   "To be announced".
2. **When the winners are decided.** On the **Projects** page choose the winners, type the Active Champ's name and press
   **Save winners**.
3. **Reveal them.** Press **Announce winners** for the full-screen animation. It works straight away.
4. **Carry on with the slides.** The award slides fill in with the real names within a minute or two. The Projects page
   says when they are ready. If the slides were already open, reload them first.

Changes between 10 at night and 7 in the morning take up to about five minutes. **Classroom slides → Update now** in the
master deck does it at once.

Changing a link later updates the same slides. Change the general content only in the master deck: slides already made
don't pick that up until you choose **Make a new copy** for the room. After the event's day, slides are left alone.

## If something looks wrong

Choose **Classroom slides → Status** in the master deck. It shows the last contact, the last problem and which places
are marked.

| Message | What to do |
|---|---|
| The slides key is not correct | Make a new key on the platform and run **Set up** again |
| Another deck is connected now | Someone ran Set up in another deck. Run it here if this one is the master |
| These slides are in the Drive bin | Restore them, or choose **Make a new copy** on Event Setup |
| Not found in the slides: … | That picture or text was deleted from the room's slides. Undo it, or make a new copy |
| Not running for your account | Someone else set it up. Ask them, or run **Set up** yourself after they choose **Stop** |

The key and progress are kept with the Google account that did the setup, not in the deck. Copies of the deck and its other
editors can't see them. The script changes only the marked pictures and texts, and never deletes a file.
