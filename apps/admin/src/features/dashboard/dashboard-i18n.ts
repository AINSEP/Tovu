import { createDashboardTranslator } from "@jini-ai/admin/screens/dashboard/dashboard-i18n";
import { createDictionaryTranslator } from "@jini-ai/core/text";
import { COMMON_I18N } from "../../lib/i18n-common";
/**
 * @file Host binding of the Dashboard dictionary (`DASHBOARD_DICT`, in `@jini-ai/admin`) to THIS
 * app's common dictionary. `COMMON_I18N` composes the admin's neutral common words with the entries
 * that name the product (the Publish dialog's older-destination notice), so the Dashboard and the
 * Publish dialog it owns translate those too — the package's own neutral `t` cannot carry them.
 *
 * `DASHBOARD_DICT[locale]?.[key] ?? COMMON_I18N[locale]?.[key] ?? key`. Imported by `App.tsx` (the
 * Publish dialog's copy), `use-publish-section-button.hooks.ts` and `use-dashboard.hooks.ts`.
 */
export const FORM_RECIPIENT_NOTICE = "Form notification recipients stay local on each site; copying a form does not copy them.";

const formRecipientNotice: Record<string, string> = {
  es: "Los destinatarios de las notificaciones de formularios se quedan en cada sitio. Al copiar un formulario, sus destinatarios no se copian.",
  de: "Die Empfänger von Formularbenachrichtigungen bleiben auf der jeweiligen Website. Beim Kopieren eines Formulars werden sie nicht kopiert.",
  it: "I destinatari delle notifiche dei moduli restano sul rispettivo sito. Quando copi un modulo, i destinatari non vengono copiati.",
  "zh-CN": "表单通知的收件人保留在各自的站点上。复制表单时不会复制收件人。",
  "zh-TW": "表單通知的收件者保留在各自的網站上。複製表單時不會複製收件者。",
  ar: "يبقى مستلمو إشعارات النماذج في كل موقع. عند نسخ نموذج، لا يُنسخ المستلمون معه.",
  fa: "گیرندگان اعلان‌های فرم در همان سایت باقی می‌مانند. با کپی کردن فرم، گیرندگان آن کپی نمی‌شوند.",
  ru: "Получатели уведомлений о формах остаются на каждом сайте. При копировании формы получатели не копируются.",
  ja: "フォーム通知の受信者は各サイトに保持されます。フォームをコピーしても受信者はコピーされません。",
  id: "Penerima notifikasi formulir tetap berada di situs masing-masing. Menyalin formulir tidak menyalin penerimanya.",
  "pt-BR": "Os destinatários das notificações de formulários permanecem em seus respectivos sites. Copiar um formulário não copia seus destinatários.",
  ko: "양식 알림 수신자는 각 사이트에 유지됩니다. 양식을 복사해도 수신자는 복사되지 않습니다.",
  pl: "Odbiorcy powiadomień z formularzy pozostają w danej witrynie. Skopiowanie formularza nie kopiuje jego odbiorców.",
  hu: "Az űrlapértesítések címzettjei az adott webhelyen maradnak. Az űrlap másolásakor a címzettek nem másolódnak át.",
  fr: "Les destinataires des notifications de formulaire restent sur leur site. Copier un formulaire ne copie pas ses destinataires.",
  uk: "Одержувачі сповіщень від форм залишаються на відповідному сайті. Під час копіювання форми одержувачі не копіюються.",
  tr: "Form bildirimi alıcıları kendi sitelerinde kalır. Bir form kopyalandığında alıcıları kopyalanmaz.",
  th: "ผู้รับการแจ้งเตือนของแบบฟอร์มจะอยู่ในเว็บไซต์เดิม เมื่อคัดลอกแบบฟอร์ม ระบบจะไม่คัดลอกผู้รับไปด้วย",
  hi: "फ़ॉर्म सूचनाओं के प्राप्तकर्ता अपनी-अपनी साइट पर बने रहते हैं। फ़ॉर्म की प्रतिलिपि बनाने पर उसके प्राप्तकर्ता कॉपी नहीं होते।",
  ur: "فارم کی اطلاعات کے وصول کنندگان اپنی اپنی سائٹ پر رہتے ہیں۔ فارم کی نقل بنانے سے اس کے وصول کنندگان نقل نہیں ہوتے۔",
  bn: "ফর্মের বিজ্ঞপ্তি প্রাপকেরা নিজ নিজ সাইটে থাকেন। ফর্ম অনুলিপি করলে তার প্রাপকদের অনুলিপি হয় না।",
};

// Export the host overlay so the dictionary audit verifies it alongside the shared dashboard copy.
export const FORM_RECIPIENT_I18N = Object.fromEntries(Object.entries(formRecipientNotice).map(([locale, text]) => [
  locale,
  { [FORM_RECIPIENT_NOTICE]: text },
]));

const translateDashboard = createDashboardTranslator({ commonDictionary: COMMON_I18N });
const translateFormRecipientNotice = createDictionaryTranslator({ featureDictionary: FORM_RECIPIENT_I18N });

export const t: typeof translateDashboard = Object.assign(
  (required: Parameters<typeof translateDashboard>[0]) =>
    required.key === FORM_RECIPIENT_NOTICE
      ? translateFormRecipientNotice(required)
      : translateDashboard(required),
  { dictionary: translateDashboard.dictionary },
);
