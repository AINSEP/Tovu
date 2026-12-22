import { COMMON_I18N } from "../../lib/i18n-common";
import { createPageEditorTranslator } from "@jini-ai/admin/pages/page-editor-i18n";

import { t as postT } from "../posts/posts-i18n";

/**
 * @file Binds `@jini-ai/admin/pages/page-editor-i18n`'s Page editor translator to this app: the
 * fallback is this app's `COMMON_I18N`, and the editor vocabulary shared with the Posts editor
 * (`postEditorKeys` there) is routed to `features/posts/posts-i18n.ts`'s `t`. The dictionaries
 * themselves (`PAGE_EDITOR_DICT`, `SCRIPT_BLOCK_DICT`, markup and control copy) live in that module.
 */

/** Why a page's text is read-only here. It describes a limit of this app's host screen, so it is not
 *  in the package's page editor dictionary. */
export const PAGE_BODY_READ_ONLY_MESSAGE =
  "This page was saved in the older document format, so its text can't be edited here yet. The content is safe: Save changes only the title, URL and status.";

const PAGE_BODY_READ_ONLY_I18N: Record<string, string> = {
  es: "Esta página se guardó en el formato de documento antiguo, así que su texto todavía no se puede editar aquí. El contenido está a salvo: Guardar solo cambia el título, la URL y el estado.",
  de: "Diese Seite wurde im älteren Dokumentformat gespeichert, deshalb kann ihr Text hier noch nicht bearbeitet werden. Der Inhalt ist sicher: Speichern ändert nur Titel, URL und Status.",
  it: "Questa pagina è stata salvata nel vecchio formato documento, quindi il testo non può ancora essere modificato qui. Il contenuto è al sicuro: Salva modifica solo titolo, URL e stato.",
  "zh-CN": "此页面是以旧版文档格式保存的，因此暂时无法在此编辑其文字。内容是安全的：保存只会更改标题、网址和状态。",
  "zh-TW": "此頁面是以舊版文件格式儲存的，因此目前無法在此編輯其文字。內容是安全的：儲存只會變更標題、網址和狀態。",
  ar: "حُفظت هذه الصفحة بتنسيق المستندات القديم، لذا لا يمكن تعديل نصها هنا بعد. المحتوى في أمان: الحفظ يغيّر العنوان والرابط والحالة فقط.",
  fa: "این صفحه با قالب قدیمی سند ذخیره شده است، بنابراین متن آن هنوز اینجا قابل ویرایش نیست. محتوا امن است: ذخیره فقط عنوان، نشانی و وضعیت را تغییر می‌دهد.",
  ru: "Эта страница сохранена в старом формате документа, поэтому её текст пока нельзя редактировать здесь. Содержимое в безопасности: сохранение меняет только заголовок, URL и статус.",
  ja: "このページは以前のドキュメント形式で保存されているため、本文はまだここでは編集できません。内容は安全です。保存で変わるのはタイトル、URL、ステータスだけです。",
  id: "Halaman ini disimpan dalam format dokumen lama, jadi teksnya belum bisa diedit di sini. Kontennya aman: Simpan hanya mengubah judul, URL, dan status.",
  "pt-BR": "Esta página foi salva no formato de documento antigo, por isso o texto ainda não pode ser editado aqui. O conteúdo está seguro: Salvar altera apenas o título, o URL e o status.",
  ko: "이 페이지는 이전 문서 형식으로 저장되어 있어 아직 여기에서 본문을 편집할 수 없습니다. 내용은 안전합니다. 저장은 제목, URL, 상태만 변경합니다.",
  pl: "Ta strona została zapisana w starszym formacie dokumentu, więc nie można jeszcze edytować tutaj jej tekstu. Treść jest bezpieczna: zapis zmienia tylko tytuł, adres URL i status.",
  hu: "Ez az oldal a régebbi dokumentumformátumban lett mentve, ezért a szövege itt még nem szerkeszthető. A tartalom biztonságban van: a mentés csak a címet, az URL-t és az állapotot módosítja.",
  fr: "Cette page a été enregistrée dans l’ancien format de document, son texte ne peut donc pas encore être modifié ici. Le contenu est préservé : Enregistrer ne change que le titre, l’URL et le statut.",
  uk: "Цю сторінку збережено в старому форматі документа, тому її текст поки не можна редагувати тут. Вміст у безпеці: збереження змінює лише заголовок, URL і статус.",
  tr: "Bu sayfa eski belge biçiminde kaydedildiği için metni henüz burada düzenlenemiyor. İçerik güvende: Kaydet yalnızca başlığı, URL’yi ve durumu değiştirir.",
  th: "หน้านี้บันทึกไว้ในรูปแบบเอกสารแบบเก่า จึงยังแก้ไขข้อความที่นี่ไม่ได้ เนื้อหาปลอดภัย: การบันทึกจะเปลี่ยนเฉพาะชื่อเรื่อง URL และสถานะ",
  hi: "यह पेज पुराने दस्तावेज़ फ़ॉर्मैट में सहेजा गया था, इसलिए इसका टेक्स्ट अभी यहाँ संपादित नहीं किया जा सकता। सामग्री सुरक्षित है: सहेजने से केवल शीर्षक, URL और स्थिति बदलती है।",
  ur: "یہ صفحہ پرانے دستاویزی فارمیٹ میں محفوظ کیا گیا تھا، اس لیے اس کا متن ابھی یہاں تبدیل نہیں کیا جا سکتا۔ مواد محفوظ ہے: محفوظ کرنے سے صرف عنوان، URL اور حالت بدلتی ہے۔",
  bn: "এই পেজটি পুরনো ডকুমেন্ট ফরম্যাটে সংরক্ষিত, তাই এর লেখা এখনো এখানে সম্পাদনা করা যাবে না। বিষয়বস্তু নিরাপদ: সংরক্ষণ করলে শুধু শিরোনাম, URL ও অবস্থা বদলায়।",
};

const HOST_COMMON_I18N = Object.fromEntries(
  Object.entries(COMMON_I18N).map(([locale, words]) => [locale, { ...words, [PAGE_BODY_READ_ONLY_MESSAGE]: PAGE_BODY_READ_ONLY_I18N[locale] }]),
);

/**
 * The Page editor owns its hook/error dictionary while reusing the established Posts editor
 * translator for identical editor controls.
 */
export const t = createPageEditorTranslator({ commonDictionary: HOST_COMMON_I18N }, { sharedEditorTranslator: postT });
