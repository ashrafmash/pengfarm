// ============================================================
// INSTALLING THE PROGRAM ON THE PHONE
//
// The phone build is installable already — manifest, icons, service worker —
// but nothing in the program said so. A stranger opens the link, uses it in a
// browser tab, and never learns it can live on the home screen with its own
// icon and no address bar.
//
// One button, in two places, that does the right thing on every browser:
//
//   • Chrome / Edge on Android fire `beforeinstallprompt`; the event is kept and
//     the button replays it, which is the only way to open the real install
//     dialog;
//   • Safari on iOS never fires it, so the button explains the two taps the
//     share sheet needs;
//   • any other desktop browser gets the address-bar hint;
//   • and when the program is already running from the home screen
//     (display-mode: standalone) the whole thing disappears, because a button
//     offering to install what you are already using is noise.
// ============================================================

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallPromptEvent | null = null

export function initInstall(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Chrome would otherwise show its own mini-infobar; keeping the event lets
    // the program offer the install at a moment that makes sense.
    event.preventDefault()
    deferred = event as InstallPromptEvent
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    document.querySelectorAll('[data-install-box]').forEach((n) => ((n as HTMLElement).style.display = 'none'))
  })
}

function standalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    // iOS Safari reports it here rather than through the media query.
    (navigator as any).standalone === true
  )
}

function steps(): string {
  const ua = navigator.userAgent
  const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && 'ontouchend' in document)
  if (ios) {
    return 'آيفون (سفاري): اضغط زر المشاركة ⤴ تحت، وبعدين «إضافة إلى الشاشة الرئيسية». · iPhone (Safari): tap the Share button, then “Add to Home Screen”.'
  }
  if (/Android/i.test(ua)) {
    return 'أندرويد (كروم): اضغط ⋮ فوق على اليمين، وبعدين «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية». · Android (Chrome): open the ⋮ menu, then “Install app” or “Add to Home screen”.'
  }
  return 'من المتصفح: اضغط أيقونة التثبيت ⊕ في شريط العنوان، أو من القائمة «تثبيت». · From a desktop browser: use the install icon in the address bar.'
}

/** Wire every install button on the screen that was just drawn. */
export function wireInstall(): void {
  document.querySelectorAll('[data-install-box]').forEach((box) => {
    const el = box as HTMLElement
    if (standalone()) {
      el.style.display = 'none'
      return
    }
    el.style.display = ''
    const button = el.querySelector('[data-install-app]') as HTMLButtonElement | null
    const help = el.querySelector('[data-install-help]') as HTMLElement | null
    if (help) help.textContent = steps()
    if (button) {
      button.addEventListener('click', async () => {
        if (deferred) {
          const event = deferred
          deferred = null
          await event.prompt()
          const choice = await event.userChoice.catch(() => ({ outcome: 'dismissed' as const }))
          if (choice.outcome === 'accepted') el.style.display = 'none'
          return
        }
        // No dialog available: show the two taps this browser needs.
        if (help) {
          help.hidden = false
          help.style.display = 'block'
        }
      })
    }
  })
}
