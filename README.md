<p align="center">
  <img src="resources/night-harvest-128.png" width="96" height="96" alt="Night Harvest icon">
</p>

<h1 align="center">Night Harvest</h1>

A Windows desktop app that works with Civitai. It browses the Civitai catalog by your
own rules and downloads the models you want into a tidy local library, ready for
SwarmUI: the model file, a preview image and its details. It can run unattended,
for example overnight.

Night Harvest is tested mainly with LoRA models. Checkpoints work too but are less tested.

Source code: [github.com/pastuh/Night-Harvest](https://github.com/pastuh/Night-Harvest)

## What you can do

- **Harvest**: let the app walk through your Browse rules and download in the background.
- **Browse**: search and filter models, open their details, hide or block tags.
- **Auto or Manual**: queue matching LoRA models by themselves, or only what you click.
- **Library**: see everything you downloaded, filter it and open its folder.
- **Tag folders**: sort LoRA models into subfolders by tag.
- **Updates**: see new versions of models you already have.
- **Missing** and **Incomplete**: find models Civitai no longer has, or downloads that need a second look.
- **Early access**: see which versions need paid access; the app never buys anything.
- **Activity**: a history of what was found and downloaded.

The app is available in English, Lithuanian and Polish.

## Getting started

You need a Windows PC and [Node.js](https://nodejs.org) (the LTS version, 22.12 or newer).

1. On the GitHub page choose **Code → Download ZIP** and unpack it to a folder of its own.
2. Double-click **Night Harvest.cmd** in that folder. If Windows shows a security warning
   for the file, choose **Run**. The first start downloads about 500 MB of what the app
   needs and takes a few minutes; later starts are quicker. Keep the small console window
   open while the app runs.
3. In **Settings**, choose your LoRA and Checkpoint folders. Add your Civitai API key
   if you want downloads that need an account.
4. In **Browse → Rules**, turn on a rule and press **Save**.
5. Press **Harvest**. Choose **Auto** to download matches by themselves, or **Manual**
   to pick them, and turn **Downloads paused** off.

Already have models on disk? Use **Settings → Sync library from disk** to add them to
the library.

The **Help** tab inside the app explains every screen.

## Settings

Each change is saved by itself, and the filter box at the top finds a setting by its
name. The **Help** tab says what each setting does and when a change applies.

| Section | What is there |
|---------|---------------|
| **General & display** | Language, theme, blur, card sizes |
| **Civitai account** | API key, Test key, Remove key |
| **Folders & files** | LoRA, Checkpoint and preview folders, file names |
| **Harvest & downloads** | Harvest, Downloads paused, Auto or Manual, parallel downloads, blocked tags |
| **Browse & Library** | Default content filter, how results are shown |
| **System & logs** | Start with Windows, keep the PC awake, log and diagnostics |
| **Maintenance** | Sync library from disk, rename files, check downloaded files |
| **Optimization** | One slider from comfort to speed |

Settings are kept on your PC in `%APPDATA%\civitai-night-harvest`. Your Civitai API key
is stored there too, encrypted with your Windows account. It is never shown again,
written to a log or included in a settings export.

## Your data

- Model files go only to the folders you choose.
- The app's own requests go only to Civitai and its download servers. Images that a model
  description embeds from another site load from that site, as in a browser. Your file
  hashes are never sent.
- The first start of **Night Harvest.cmd** downloads the app's parts from npmjs.com and
  Electron from GitHub.
- Technical security notes: [SECURITY.md](SECURITY.md).

## Good to know

- Closing the window keeps the app running in the Windows tray, so downloads go on.
  To exit, right-click the tray icon and choose **Quit**.
- Use of Civitai and of the models you download is subject to Civitai's terms and to
  each creator's license.
- To update, unpack the new ZIP into a new folder and start **Night Harvest.cmd** there.
  Your settings and library stay, because they are kept in `%APPDATA%`, and **Start with
  Windows** then starts the folder you started last.

## Trademark

"Civitai" is a trademark of its owner. Night Harvest works with Civitai. It is an
independent project: it is not affiliated with, endorsed by or sponsored by Civitai.
The name "Civitai" is used only to say which service the app works with. Use of the
Civitai service and its content is subject to Civitai's own terms.

## License

Apache License 2.0. See [LICENSE](LICENSE).
