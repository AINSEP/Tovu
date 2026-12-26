/**
 * @file STAYS-HOST: host binding of the Jini Collections dictionary (`@jini-ai/admin/screens/collections/collections-i18n/create-collections-dictionary`)
 * plus product copy. The neutral dictionary data, the lifecycle failure messages and the factory live in Jini; this
 * file only binds Tovu's own `COMMON_I18N` as the shared-words fallback and re-exports the host-facing names the
 * feature's importers already use. No entry of this dictionary names the product today — one that
 * does (K3) goes in `productEntries` below, never into the Jini package.
 */
import { COMMON_I18N } from "../../lib/i18n-common";
import { createCollectionsDictionary } from "@jini-ai/admin/screens/collections/collections-i18n/create-collections-dictionary";

/** `t.dictionary[locale]?.[key] ?? COMMON_I18N[locale]?.[key] ?? key` via
 *  `createDictionaryTranslator` (same fallback `trash-i18n.ts` uses). Exported so the feature's `.hooks.ts` files
 *  (which have no JSX and build their own `t` closure the way the `.tsx` screens in this feature do) can call it
 *  directly instead of duplicating the lookup; `lifecycleFailureMessage` / `entryLifecycleFailureMessage` are the
 *  lifecycle failure messages the collection hooks surface. */
export const {
  t,
  lifecycleFailureMessage,
  entryLifecycleFailureMessage,
} = createCollectionsDictionary({ commonDictionary: COMMON_I18N });

const PUBLISHING_DESCRIPTION = "Published entries can appear in collection lists. Publishing does not create a separate page.";

const PUBLISHING_DESCRIPTIONS: Readonly<Record<string, string>> = {
  ar: "يمكن أن تظهر الإدخالات المنشورة في قوائم المجموعات. لا يؤدي النشر إلى إنشاء صفحة منفصلة.",
  bn: "প্রকাশিত এন্ট্রি সংগ্রহের তালিকায় দেখা যেতে পারে। প্রকাশ করলে আলাদা পৃষ্ঠা তৈরি হয় না।",
  de: "Veröffentlichte Einträge können in Sammlungslisten erscheinen. Beim Veröffentlichen wird keine eigene Seite erstellt.",
  es: "Las entradas publicadas pueden aparecer en las listas de colecciones. Al publicar no se crea una página independiente.",
  fa: "مدخل‌های منتشرشده می‌توانند در فهرست مجموعه‌ها نمایش داده شوند. انتشار صفحهٔ جداگانه‌ای ایجاد نمی‌کند.",
  fr: "Les entrées publiées peuvent apparaître dans les listes de collections. La publication ne crée pas de page distincte.",
  hi: "प्रकाशित प्रविष्टियाँ संग्रह की सूचियों में दिखाई दे सकती हैं। प्रकाशित करने से अलग पेज नहीं बनता।",
  hu: "A közzétett bejegyzések megjelenhetnek a gyűjteménylistákban. A közzététel nem hoz létre külön oldalt.",
  id: "Entri yang diterbitkan dapat muncul dalam daftar koleksi. Penerbitan tidak membuat halaman tersendiri.",
  it: "Le voci pubblicate possono comparire negli elenchi delle raccolte. La pubblicazione non crea una pagina separata.",
  ja: "公開した項目はコレクションの一覧に表示されることがあります。公開しても個別ページは作成されません。",
  ko: "게시된 항목은 컬렉션 목록에 표시될 수 있습니다. 게시해도 별도의 페이지는 만들어지지 않습니다.",
  pl: "Opublikowane wpisy mogą pojawiać się na listach kolekcji. Publikacja nie tworzy osobnej strony.",
  "pt-BR": "As entradas publicadas podem aparecer nas listas de coleções. A publicação não cria uma página separada.",
  ru: "Опубликованные записи могут отображаться в списках коллекций. При публикации отдельная страница не создаётся.",
  th: "รายการที่เผยแพร่แล้วสามารถแสดงในรายการของคอลเลกชันได้ การเผยแพร่จะไม่สร้างหน้าแยก",
  tr: "Yayımlanan kayıtlar koleksiyon listelerinde görünebilir. Yayımlama ayrı bir sayfa oluşturmaz.",
  uk: "Опубліковані записи можуть відображатися у списках колекцій. Публікація не створює окремої сторінки.",
  ur: "شائع شدہ اندراجات مجموعوں کی فہرستوں میں دکھائی دے سکتے ہیں۔ شائع کرنے سے الگ صفحہ نہیں بنتا۔",
  "zh-CN": "已发布的条目可能会显示在集合列表中。发布不会创建独立页面。",
  "zh-TW": "已發布的項目可能會顯示在集合清單中。發布不會建立獨立頁面。",
};

/** The shared editor uses this header description slot. Public entry URLs depend on the host. */
export function collectionEntryEditorText({ locale, key }: { locale: string; key: string }, _optional = {}): string {
  if (key === "Update this entry's title, fields, and body.") {
    return PUBLISHING_DESCRIPTIONS[locale] ?? PUBLISHING_DESCRIPTION;
  }
  return t({ locale, key });
}
