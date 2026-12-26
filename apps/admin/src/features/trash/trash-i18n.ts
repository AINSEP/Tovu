import { COMMON_I18N } from "../../lib/i18n-common";
import { createTrashDictionary } from "@jini-ai/admin/screens/trash/trash-i18n/create-trash-dictionary";

/**
 * @file STAYS-HOST: host binding of the Jini Trash dictionary (`@jini-ai/admin/screens/trash/trash-i18n/create-trash-dictionary`)
 * plus product copy. The neutral dictionary data and its factory live in Jini; this file binds Tovu's own
 * `COMMON_I18N` as the shared-words fallback and carries the one entry that names the product (K3) in `productEntries`.
 * `rules.ts`'s `describeTrashLoadError` reads that entry.
 */
const productEntries: Record<string, Record<string, string>> = {
  es: { "The Tovu API did not respond. Try refreshing the Trash.": "La API de Tovu no respondió. Prueba a actualizar la papelera." },
  id: { "The Tovu API did not respond. Try refreshing the Trash.": "API Tovu tidak merespons. Coba muat ulang Sampah." },
  de: { "The Tovu API did not respond. Try refreshing the Trash.": "Die Tovu-API hat nicht geantwortet. Versuche, den Papierkorb zu aktualisieren." },
  "zh-CN": { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API 未响应。请尝试刷新回收站。" },
  "zh-TW": { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API 未回應。請嘗試重新整理資源回收筒。" },
  "pt-BR": { "The Tovu API did not respond. Try refreshing the Trash.": "A API do Tovu não respondeu. Tente atualizar a Lixeira." },
  ru: { "The Tovu API did not respond. Try refreshing the Trash.": "API Tovu не ответил. Попробуйте обновить корзину." },
  fa: { "The Tovu API did not respond. Try refreshing the Trash.": "API تووو پاسخ نداد. زباله‌دان را تازه‌سازی کنید." },
  ar: { "The Tovu API did not respond. Try refreshing the Trash.": "لم تستجب واجهة Tovu البرمجية. جرّب تحديث سلة المهملات." },
  ja: { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API が応答しませんでした。ゴミ箱を再読み込みしてください。" },
  ko: { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API가 응답하지 않았습니다. 휴지통을 새로고침해 보세요." },
  pl: { "The Tovu API did not respond. Try refreshing the Trash.": "API Tovu nie odpowiedziało. Spróbuj odświeżyć Kosz." },
  hu: { "The Tovu API did not respond. Try refreshing the Trash.": "A Tovu API nem válaszolt. Próbálja meg frissíteni a Kukát." },
  fr: { "The Tovu API did not respond. Try refreshing the Trash.": "L’API Tovu n’a pas répondu. Essayez d’actualiser la corbeille." },
  uk: { "The Tovu API did not respond. Try refreshing the Trash.": "API Tovu не відповів. Спробуйте оновити кошик." },
  tr: { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API yanıt vermedi. Çöp kutusunu yenilemeyi deneyin." },
  th: { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API ไม่ตอบสนอง ลองรีเฟรชถังขยะ" },
  it: { "The Tovu API did not respond. Try refreshing the Trash.": "L’API di Tovu non ha risposto. Prova ad aggiornare il Cestino." },
  hi: { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API ने जवाब नहीं दिया। ट्रैश को रीफ़्रेश करके देखें।" },
  ur: { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API نے جواب نہیں دیا۔ ردی کی ٹوکری کو ریفریش کریں۔" },
  bn: { "The Tovu API did not respond. Try refreshing the Trash.": "Tovu API সাড়া দেয়নি। ট্র্যাশ রিফ্রেশ করে দেখুন।" },
};

const { dictionary: TRASH_DICT, t: translateTrash } = createTrashDictionary({ commonDictionary: COMMON_I18N, productEntries });
export { TRASH_DICT };

const coverageKey = "Deleted items wait here so you can restore them until their days run out. Collection entries aren't kept in Trash. Deleted theme files go to the theme's own trash — ask the assistant to restore them.";
// Keep the original retention and theme-file guidance in every locale.
const coverageCopy: Record<string, string> = {
  "en": "Deleted items wait here so you can restore them until their days run out. Deleted theme files go to the theme's own trash — ask the assistant to restore them.",
  "es": "Los elementos eliminados esperan aquí para que puedas restaurarlos hasta que se agoten sus días. Los archivos de temas eliminados van a la papelera del propio tema; pide al asistente que los restaure.",
  "id": "Item yang dihapus menunggu di sini agar Anda dapat memulihkannya sampai harinya habis. File tema yang dihapus masuk ke sampah tema itu sendiri — minta asisten untuk memulihkannya.",
  "de": "Gelöschte Elemente warten hier, damit du sie wiederherstellen kannst, bis ihre Tage abgelaufen sind. Gelöschte Theme-Dateien landen im eigenen Papierkorb des Themes — bitte den Assistenten, sie wiederherzustellen.",
  "zh-CN": "已删除的项目会保留在这里，在剩余天数用完之前都可以恢复。删除的主题文件会进入主题自己的回收站，请让助手恢复它们。",
  "zh-TW": "已刪除的項目會保留在這裡，在剩餘天數用完之前都可以還原。刪除的佈景主題檔案會進入該主題自己的垃圾桶，請讓助理還原。",
  "pt-BR": "Os itens excluídos ficam aqui para que você possa restaurá-los até que os dias acabem. Os arquivos de tema excluídos vão para a lixeira do próprio tema — peça ao assistente para restaurá-los.",
  "ru": "Удалённые элементы хранятся здесь, и их можно восстановить, пока не истекут их дни. Удалённые файлы темы попадают в собственную корзину темы — попросите ассистента восстановить их.",
  "fa": "موارد حذف‌شده اینجا می‌مانند تا بتوانید تا پایان روزهایشان آن‌ها را بازیابی کنید. فایل‌های حذف‌شدهٔ پوسته به سطل زبالهٔ خود پوسته می‌روند — از دستیار بخواهید آن‌ها را بازیابی کند.",
  "ar": "تنتظر العناصر المحذوفة هنا لتتمكن من استعادتها حتى تنتهي أيامها. تنتقل ملفات القالب المحذوفة إلى سلة مهملات القالب نفسه — اطلب من المساعد استعادتها.",
  "ja": "削除した項目は残り日数がなくなるまでここに保管され、復元できます。削除したテーマファイルはテーマ専用のゴミ箱に移動します。復元はアシスタントに依頼してください。",
  "ko": "삭제된 항목은 남은 일수가 끝날 때까지 여기에 보관되며 복원할 수 있습니다. 삭제한 테마 파일은 해당 테마의 휴지통으로 이동합니다. 복원하려면 어시스턴트에게 요청하세요.",
  "pl": "Usunięte elementy czekają tutaj, aby można je było przywrócić, dopóki nie upłyną ich dni. Usunięte pliki motywu trafiają do kosza danego motywu — poproś asystenta o ich przywrócenie.",
  "hu": "A törölt elemek itt várnak, így visszaállíthatja őket, amíg le nem telnek a napjaik. A törölt témafájlok a téma saját kukájába kerülnek — kérd meg az asszisztenst a visszaállításukra.",
  "fr": "Les éléments supprimés attendent ici pour que vous puissiez les restaurer jusqu’à la fin de leurs jours restants. Les fichiers de thème supprimés vont dans la corbeille du thème — demandez à l’assistant de les restaurer.",
  "uk": "Видалені елементи зберігаються тут, і їх можна відновити, доки не минуть їхні дні. Видалені файли теми потрапляють до власного кошика теми — попросіть асистента відновити їх.",
  "tr": "Silinen öğeler, günleri dolana kadar geri yükleyebilmeniz için burada bekler. Silinen tema dosyaları temanın kendi çöp kutusuna gider — geri yüklemek için asistandan yardım isteyin.",
  "th": "รายการที่ลบจะรออยู่ที่นี่ เพื่อให้คุณกู้คืนได้จนกว่าจะครบจำนวนวัน ไฟล์ธีมที่ลบจะไปอยู่ในถังขยะของธีมนั้น — ขอให้ผู้ช่วยกู้คืนไฟล์ได้",
  "it": "Gli elementi eliminati restano qui, così puoi ripristinarli finché non scadono i loro giorni. I file del tema eliminati vanno nel cestino del tema stesso — chiedi all’assistente di ripristinarli.",
  "hi": "हटाए गए आइटम यहाँ रहते हैं ताकि उनके दिन पूरे होने तक आप उन्हें पुनर्स्थापित कर सकें। हटाई गई थीम फ़ाइलें थीम के अपने ट्रैश में जाती हैं — उन्हें बहाल करने के लिए असिस्टेंट से कहें।",
  "ur": "حذف شدہ آئٹمز یہاں رہتے ہیں تاکہ ان کے دن پورے ہونے تک آپ انہیں بحال کر سکیں۔ حذف شدہ تھیم فائلیں تھیم کے اپنے کوڑے دان میں جاتی ہیں — انہیں بحال کرنے کے لیے اسسٹنٹ سے کہیں۔",
  "bn": "মুছে ফেলা আইটেমগুলো এখানে থাকে, যাতে তাদের দিন শেষ না হওয়া পর্যন্ত আপনি সেগুলো পুনরুদ্ধার করতে পারেন। মুছে ফেলা থিম ফাইলগুলো থিমের নিজস্ব ট্র্যাশে যায় — সেগুলো পুনরুদ্ধার করতে সহকারীকে বলুন।",
};

export function t(input: Parameters<typeof translateTrash>[0], _optional = {}): string {
  return input.key === coverageKey ? coverageCopy[input.locale] ?? coverageCopy.en! : translateTrash(input);
}
