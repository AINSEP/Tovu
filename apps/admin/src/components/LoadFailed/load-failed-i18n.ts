type Copy = readonly [tryAgain: string, post: string, settings: string, action: string, showDetails: string, copyDetails: string];

const KEYS = [
  "Try again",
  "Couldn't load this post.",
  "Couldn't load these settings.",
  "Try again, or copy the details and report this problem.",
  "Show details",
  "Copy details",
] as const;

const COPY: Record<string, Copy> = {
  es: ["Reintentar", "No se pudo cargar esta entrada.", "No se pudieron cargar estos ajustes.", "Vuelve a intentarlo o copia los detalles e informa del problema.", "Mostrar detalles", "Copiar detalles"],
  id: ["Coba lagi", "Tidak dapat memuat postingan ini.", "Tidak dapat memuat pengaturan ini.", "Coba lagi, atau salin detailnya dan laporkan masalah ini.", "Tampilkan detail", "Salin detail"],
  de: ["Erneut versuchen", "Dieser Beitrag konnte nicht geladen werden.", "Diese Einstellungen konnten nicht geladen werden.", "Versuche es erneut oder kopiere die Details und melde das Problem.", "Details anzeigen", "Details kopieren"],
  "zh-CN": ["重试", "无法加载这篇文章。", "无法加载这些设置。", "请重试，或复制详细信息并报告此问题。", "显示详细信息", "复制详细信息"],
  "zh-TW": ["重試", "無法載入這篇文章。", "無法載入這些設定。", "請重試，或複製詳細資料並回報此問題。", "顯示詳細資料", "複製詳細資料"],
  "pt-BR": ["Tentar novamente", "Não foi possível carregar este post.", "Não foi possível carregar estas configurações.", "Tente novamente ou copie os detalhes e informe o problema.", "Mostrar detalhes", "Copiar detalhes"],
  ru: ["Повторить", "Не удалось загрузить эту запись.", "Не удалось загрузить эти настройки.", "Повторите попытку или скопируйте подробности и сообщите о проблеме.", "Показать подробности", "Копировать подробности"],
  fa: ["تلاش دوباره", "این نوشته بارگذاری نشد.", "این تنظیمات بارگذاری نشد.", "دوباره تلاش کنید، یا جزئیات را کپی و مشکل را گزارش کنید.", "نمایش جزئیات", "کپی جزئیات"],
  ar: ["إعادة المحاولة", "تعذّر تحميل هذه المقالة.", "تعذّر تحميل هذه الإعدادات.", "أعد المحاولة، أو انسخ التفاصيل وأبلغ عن المشكلة.", "عرض التفاصيل", "نسخ التفاصيل"],
  hi: ["फिर कोशिश करें", "यह पोस्ट लोड नहीं हो सकी।", "ये सेटिंग्स लोड नहीं हो सकीं।", "फिर कोशिश करें, या विवरण कॉपी करके समस्या की रिपोर्ट करें।", "विवरण दिखाएँ", "विवरण कॉपी करें"],
  ur: ["دوبارہ کوشش کریں", "یہ پوسٹ لوڈ نہیں ہو سکی۔", "یہ ترتیبات لوڈ نہیں ہو سکیں۔", "دوبارہ کوشش کریں، یا تفصیلات کاپی کر کے مسئلہ رپورٹ کریں۔", "تفصیلات دکھائیں", "تفصیلات کاپی کریں"],
  bn: ["আবার চেষ্টা করুন", "এই পোস্টটি লোড করা যায়নি।", "এই সেটিংস লোড করা যায়নি।", "আবার চেষ্টা করুন, অথবা বিস্তারিত কপি করে সমস্যাটি জানান।", "বিস্তারিত দেখান", "বিস্তারিত কপি করুন"],
  ja: ["再試行", "この投稿を読み込めませんでした。", "この設定を読み込めませんでした。", "再試行するか、詳細をコピーして問題を報告してください。", "詳細を表示", "詳細をコピー"],
  ko: ["다시 시도", "이 글을 불러오지 못했습니다.", "이 설정을 불러오지 못했습니다.", "다시 시도하거나 세부 정보를 복사해 문제를 신고하세요.", "세부 정보 표시", "세부 정보 복사"],
  pl: ["Spróbuj ponownie", "Nie udało się wczytać tego wpisu.", "Nie udało się wczytać tych ustawień.", "Spróbuj ponownie albo skopiuj szczegóły i zgłoś problem.", "Pokaż szczegóły", "Kopiuj szczegóły"],
  tr: ["Tekrar dene", "Bu yazı yüklenemedi.", "Bu ayarlar yüklenemedi.", "Tekrar deneyin veya ayrıntıları kopyalayıp sorunu bildirin.", "Ayrıntıları göster", "Ayrıntıları kopyala"],
  th: ["ลองอีกครั้ง", "โหลดโพสต์นี้ไม่ได้", "โหลดการตั้งค่าเหล่านี้ไม่ได้", "ลองอีกครั้ง หรือคัดลอกรายละเอียดแล้วรายงานปัญหานี้", "แสดงรายละเอียด", "คัดลอกรายละเอียด"],
  it: ["Riprova", "Impossibile caricare questo articolo.", "Impossibile caricare queste impostazioni.", "Riprova oppure copia i dettagli e segnala il problema.", "Mostra dettagli", "Copia dettagli"],
  hu: ["Újrapróbálás", "Ezt a bejegyzést nem sikerült betölteni.", "Ezeket a beállításokat nem sikerült betölteni.", "Próbálja újra, vagy másolja ki a részleteket, és jelentse a problémát.", "Részletek megjelenítése", "Részletek másolása"],
  fr: ["Réessayer", "Impossible de charger cet article.", "Impossible de charger ces réglages.", "Réessayez, ou copiez les détails et signalez le problème.", "Afficher les détails", "Copier les détails"],
  uk: ["Спробувати ще раз", "Не вдалося завантажити цей запис.", "Не вдалося завантажити ці налаштування.", "Спробуйте ще раз або скопіюйте подробиці й повідомте про проблему.", "Показати подробиці", "Копіювати подробиці"],
};

/** English is the key itself, so an unknown locale or a string not listed here passes through. */
export function tLoadFailed({ locale, key }: { locale: string; key: string }, _optional: Record<string, never> = {}): string {
  return COPY[locale]?.[KEYS.indexOf(key as (typeof KEYS)[number])] ?? key;
}
