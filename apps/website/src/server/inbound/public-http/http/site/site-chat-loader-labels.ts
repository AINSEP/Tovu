/**
 * Labels of the visitor chat's launcher button, in the widget dictionary's locales. The server writes them into
 * the page because the loader has a 3 KB budget and runs before any widget code, so it cannot carry the dictionary
 * in `apps/site-chat/src/site-chat-i18n.ts`. A site-chat test keeps the two in step.
 */
const ENGLISH = ['Chat with this site', 'Loading chat…', 'Chat could not load. Activate to retry.'] as const;
const ROWS: Readonly<Record<string, readonly [string, string, string]>> = {
  es: ['Chatea con este sitio', 'Cargando el chat…', 'No se pudo cargar el chat. Actívalo para reintentar.'],
  id: ['Mengobrol dengan situs ini', 'Memuat obrolan…', 'Obrolan gagal dimuat. Aktifkan untuk mencoba lagi.'],
  de: ['Mit dieser Website chatten', 'Chat wird geladen…', 'Chat konnte nicht geladen werden. Zum erneuten Versuch aktivieren.'],
  'zh-CN': ['与本站聊天', '正在加载聊天…', '聊天加载失败。激活后重试。'],
  'zh-TW': ['與本站聊天', '正在載入聊天…', '聊天載入失敗。啟用後重試。'],
  'pt-BR': ['Converse com este site', 'Carregando o chat…', 'Não foi possível carregar o chat. Ative para tentar novamente.'],
  ru: ['Чат с этим сайтом', 'Загрузка чата…', 'Не удалось загрузить чат. Нажмите, чтобы повторить.'],
  fa: ['گفتگو با این سایت', 'در حال بارگذاری گفتگو…', 'گفتگو بارگذاری نشد. برای تلاش دوباره فعال کنید.'],
  ar: ['الدردشة مع هذا الموقع', 'جارٍ تحميل الدردشة…', 'تعذّر تحميل الدردشة. فعّل الزر لإعادة المحاولة.'],
  ja: ['このサイトとチャット', 'チャットを読み込んでいます…', 'チャットを読み込めませんでした。もう一度試すには選択してください。'],
  ko: ['이 사이트와 채팅하기', '채팅을 불러오는 중…', '채팅을 불러오지 못했습니다. 다시 시도하려면 선택하세요.'],
  pl: ['Czat z tą witryną', 'Wczytywanie czatu…', 'Nie udało się wczytać czatu. Aktywuj, aby spróbować ponownie.'],
  hu: ['Csevegés ezzel az oldallal', 'Csevegés betöltése…', 'A csevegés nem tölthető be. Aktiváld az újrapróbáláshoz.'],
  fr: ['Discuter avec ce site', 'Chargement du chat…', "Le chat n'a pas pu se charger. Activez pour réessayer."],
  uk: ['Чат із цим сайтом', 'Завантаження чату…', 'Не вдалося завантажити чат. Натисніть, щоб повторити.'],
  tr: ['Bu siteyle sohbet et', 'Sohbet yükleniyor…', 'Sohbet yüklenemedi. Yeniden denemek için etkinleştirin.'],
  th: ['แชทกับเว็บไซต์นี้', 'กำลังโหลดแชท…', 'โหลดแชทไม่สำเร็จ กดเพื่อลองอีกครั้ง'],
  it: ['Chatta con questo sito', 'Caricamento della chat…', 'Impossibile caricare la chat. Attiva per riprovare.'],
  hi: ['इस साइट से चैट करें', 'चैट लोड हो रही है…', 'चैट लोड नहीं हो सकी। फिर से कोशिश करने के लिए सक्रिय करें।'],
  ur: ['اس سائٹ سے چیٹ کریں', 'چیٹ لوڈ ہو رہی ہے…', 'چیٹ لوڈ نہیں ہو سکی۔ دوبارہ کوشش کے لیے فعال کریں۔'],
  bn: ['এই সাইটের সাথে চ্যাট করুন', 'চ্যাট লোড হচ্ছে…', 'চ্যাট লোড করা যায়নি। আবার চেষ্টা করতে সক্রিয় করুন।'],
};

/** Same regional choice as the widget: Portuguese and Chinese exist only as regional rows. */
function baseLocale({ language }: { language: string }): string {
  const base = (language.split('-')[0] ?? '').toLowerCase();
  if (base === 'pt') return 'pt-BR';
  if (base !== 'zh') return base;
  return !/-hans\b/i.test(language) && /-(hant|tw|hk|mo)\b/i.test(language) ? 'zh-TW' : 'zh-CN';
}

/** Launcher labels for a page language, English when the language has no row. O(1). */
export function siteChatLoaderLabels({ language }: { language: string }): { open: string; loading: string; retry: string } {
  const locale = Object.keys(ROWS).find(key => key.toLowerCase() === language.toLowerCase()) ?? baseLocale({ language });
  const [open, loading, retry] = (Object.hasOwn(ROWS, locale) ? ROWS[locale] : undefined) ?? ENGLISH;
  return { open, loading, retry };
}
