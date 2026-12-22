import { COMMON_I18N } from "../../lib/i18n-common";
import { createPageEditorTranslator } from "@jini-ai/admin/pages/page-editor-i18n";

import { t as postT } from "../posts/posts-i18n";

/**
 * @file Binds `@jini-ai/admin/pages/page-editor-i18n`'s Page editor translator to this app: the
 * fallback is this app's `COMMON_I18N`, and the editor vocabulary shared with the Posts editor
 * (`postEditorKeys` there) is routed to `features/posts/posts-i18n.ts`'s `t`. The dictionaries
 * themselves (`PAGE_EDITOR_DICT`, `SCRIPT_BLOCK_DICT`, markup and control copy) live in that module.
 */

/** Copy for a page whose text is read-only here, and for converting it. It describes this app's host
 *  screen, so it is not in the package's page editor dictionary. */
export const PAGE_BODY_MESSAGES = {
  readOnly: "This page was saved in the older document format, so its text can't be edited here. Convert it to an HTML page to edit it. Until then, Save changes only the title, URL and status.",
  convert: "Convert to HTML to edit",
  confirmTitle: "Convert to HTML?",
  confirmBody: "The page becomes an HTML page. You can't switch it back from the admin, and it may look slightly different, so check the preview afterwards. If the page is published, the change is live right away.",
  confirm: "Convert page",
  saveFirst: "Save your other changes before converting.",
  changedElsewhere: "This page was changed somewhere else, so it was not converted. The latest version is shown now.",
  failed: "Converting this page failed. Check the preview before saving.",
} as const;

const PAGE_BODY_I18N: Record<string, Record<keyof typeof PAGE_BODY_MESSAGES, string>> = {
  es: {
    readOnly: "Esta página se guardó en el formato de documento antiguo, así que su texto no se puede editar aquí. Conviértela en una página HTML para editarla. Hasta entonces, Guardar solo cambia el título, la URL y el estado.",
    convert: "Convertir a HTML para editar",
    confirmTitle: "¿Convertir a HTML?",
    confirmBody: "La página pasa a ser una página HTML. No se puede revertir desde el panel de administración y puede verse un poco distinta, así que revisa después la vista previa. Si la página está publicada, el cambio se ve de inmediato.",
    confirm: "Convertir página",
    saveFirst: "Guarda los demás cambios antes de convertir.",
    changedElsewhere: "Esta página se cambió en otro lugar, así que no se convirtió. Ahora se muestra la versión más reciente.",
    failed: "No se pudo convertir esta página. Revisa la vista previa antes de guardar.",
  },
  de: {
    readOnly: "Diese Seite wurde im älteren Dokumentformat gespeichert, deshalb kann ihr Text hier nicht bearbeitet werden. Wandle sie in eine HTML-Seite um, um sie zu bearbeiten. Bis dahin ändert Speichern nur Titel, URL und Status.",
    convert: "Zum Bearbeiten in HTML umwandeln",
    confirmTitle: "In HTML umwandeln?",
    confirmBody: "Die Seite wird zu einer HTML-Seite. In der Verwaltung lässt sich das nicht rückgängig machen, und sie kann etwas anders aussehen, prüfe also danach die Vorschau. Ist die Seite veröffentlicht, ist die Änderung sofort sichtbar.",
    confirm: "Seite umwandeln",
    saveFirst: "Speichere deine anderen Änderungen, bevor du umwandelst.",
    changedElsewhere: "Diese Seite wurde an anderer Stelle geändert und deshalb nicht umgewandelt. Jetzt wird die neueste Version angezeigt.",
    failed: "Die Seite konnte nicht umgewandelt werden. Prüfe die Vorschau, bevor du speicherst.",
  },
  it: {
    readOnly: "Questa pagina è stata salvata nel vecchio formato documento, quindi il testo non può essere modificato qui. Convertila in una pagina HTML per modificarla. Fino ad allora, Salva modifica solo titolo, URL e stato.",
    convert: "Converti in HTML per modificare",
    confirmTitle: "Convertire in HTML?",
    confirmBody: "La pagina diventa una pagina HTML. Dal pannello di amministrazione non si può tornare indietro e l’aspetto potrebbe cambiare leggermente, quindi controlla poi l’anteprima. Se la pagina è pubblicata, la modifica è subito visibile.",
    confirm: "Converti pagina",
    saveFirst: "Salva le altre modifiche prima di convertire.",
    changedElsewhere: "Questa pagina è stata modificata altrove, quindi non è stata convertita. Ora è mostrata la versione più recente.",
    failed: "Conversione della pagina non riuscita. Controlla l’anteprima prima di salvare.",
  },
  "zh-CN": {
    readOnly: "此页面是以旧版文档格式保存的，因此无法在此编辑其文字。将其转换为 HTML 页面后即可编辑。在此之前，保存只会更改标题、网址和状态。",
    convert: "转换为 HTML 以编辑",
    confirmTitle: "转换为 HTML？",
    confirmBody: "该页面将变为 HTML 页面。无法在管理后台中改回，外观也可能略有不同，因此请在转换后查看预览。如果页面已发布，更改会立即生效。",
    confirm: "转换页面",
    saveFirst: "请先保存其他更改，然后再转换。",
    changedElsewhere: "此页面已在别处被更改，因此未进行转换。现在显示的是最新版本。",
    failed: "页面转换失败。请在保存前查看预览。",
  },
  "zh-TW": {
    readOnly: "此頁面是以舊版文件格式儲存的，因此無法在此編輯其文字。將其轉換為 HTML 頁面後即可編輯。在此之前，儲存只會變更標題、網址和狀態。",
    convert: "轉換為 HTML 以編輯",
    confirmTitle: "轉換為 HTML？",
    confirmBody: "此頁面將變成 HTML 頁面。無法在管理後台改回，外觀也可能略有不同，因此轉換後請查看預覽。如果頁面已發佈，變更會立即生效。",
    confirm: "轉換頁面",
    saveFirst: "請先儲存其他變更，再進行轉換。",
    changedElsewhere: "此頁面已在別處變更，因此未進行轉換。現在顯示的是最新版本。",
    failed: "頁面轉換失敗。請在儲存前查看預覽。",
  },
  ar: {
    readOnly: "حُفظت هذه الصفحة بتنسيق المستندات القديم، لذا لا يمكن تعديل نصها هنا. حوّلها إلى صفحة HTML لتعديلها. وحتى ذلك الحين، الحفظ يغيّر العنوان والرابط والحالة فقط.",
    convert: "التحويل إلى HTML للتعديل",
    confirmTitle: "التحويل إلى HTML؟",
    confirmBody: "تصبح الصفحة صفحة HTML. لا يمكن التراجع عن ذلك من لوحة الإدارة، وقد يختلف مظهرها قليلًا، لذا تحقق من المعاينة بعد ذلك. إذا كانت الصفحة منشورة، يظهر التغيير فورًا.",
    confirm: "تحويل الصفحة",
    saveFirst: "احفظ تغييراتك الأخرى قبل التحويل.",
    changedElsewhere: "تم تغيير هذه الصفحة في مكان آخر، لذا لم يتم تحويلها. تُعرض الآن أحدث نسخة.",
    failed: "تعذّر تحويل هذه الصفحة. تحقق من المعاينة قبل الحفظ.",
  },
  fa: {
    readOnly: "این صفحه با قالب قدیمی سند ذخیره شده است، بنابراین متن آن اینجا قابل ویرایش نیست. برای ویرایش، آن را به صفحه HTML تبدیل کنید. تا آن زمان، ذخیره فقط عنوان، نشانی و وضعیت را تغییر می‌دهد.",
    convert: "تبدیل به HTML برای ویرایش",
    confirmTitle: "به HTML تبدیل شود؟",
    confirmBody: "این صفحه به صفحه HTML تبدیل می‌شود. از بخش مدیریت نمی‌توان آن را برگرداند و ظاهر آن ممکن است کمی تغییر کند، پس بعد از تبدیل پیش‌نمایش را بررسی کنید. اگر صفحه منتشر شده باشد، تغییر بلافاصله دیده می‌شود.",
    confirm: "تبدیل صفحه",
    saveFirst: "پیش از تبدیل، تغییرات دیگر را ذخیره کنید.",
    changedElsewhere: "این صفحه در جای دیگری تغییر کرده است، بنابراین تبدیل نشد. اکنون آخرین نسخه نمایش داده می‌شود.",
    failed: "تبدیل این صفحه ناموفق بود. پیش از ذخیره، پیش‌نمایش را بررسی کنید.",
  },
  ru: {
    readOnly: "Эта страница сохранена в старом формате документа, поэтому её текст нельзя редактировать здесь. Преобразуйте её в HTML-страницу, чтобы редактировать. До этого сохранение меняет только заголовок, URL и статус.",
    convert: "Преобразовать в HTML для редактирования",
    confirmTitle: "Преобразовать в HTML?",
    confirmBody: "Страница станет HTML-страницей. Вернуть прежний формат из панели управления нельзя, и внешний вид может немного измениться, поэтому затем проверьте предпросмотр. Если страница опубликована, изменение сразу станет видно.",
    confirm: "Преобразовать страницу",
    saveFirst: "Перед преобразованием сохраните другие изменения.",
    changedElsewhere: "Эту страницу изменили в другом месте, поэтому она не преобразована. Сейчас показана последняя версия.",
    failed: "Не удалось преобразовать страницу. Проверьте предпросмотр перед сохранением.",
  },
  ja: {
    readOnly: "このページは以前のドキュメント形式で保存されているため、ここでは本文を編集できません。編集するには HTML ページに変換してください。変換するまで、保存で変わるのはタイトル、URL、ステータスだけです。",
    convert: "HTML に変換して編集",
    confirmTitle: "HTML に変換しますか？",
    confirmBody: "このページは HTML ページになります。管理画面からは元に戻せず、見た目が少し変わる可能性があるため、変換後にプレビューを確認してください。公開中のページの場合、変更はすぐに反映されます。",
    confirm: "ページを変換",
    saveFirst: "変換する前に、ほかの変更を保存してください。",
    changedElsewhere: "このページは別の場所で変更されたため、変換しませんでした。現在は最新のバージョンを表示しています。",
    failed: "ページを変換できませんでした。保存する前にプレビューを確認してください。",
  },
  id: {
    readOnly: "Halaman ini disimpan dalam format dokumen lama, jadi teksnya tidak bisa diedit di sini. Ubah menjadi halaman HTML untuk mengeditnya. Sebelum itu, Simpan hanya mengubah judul, URL, dan status.",
    convert: "Ubah ke HTML untuk mengedit",
    confirmTitle: "Ubah ke HTML?",
    confirmBody: "Halaman ini menjadi halaman HTML. Perubahan ini tidak bisa dibatalkan dari admin dan tampilannya mungkin sedikit berbeda, jadi periksa pratinjau setelahnya. Jika halaman sudah terbit, perubahan langsung terlihat.",
    confirm: "Ubah halaman",
    saveFirst: "Simpan perubahan lain sebelum mengubah format.",
    changedElsewhere: "Halaman ini diubah di tempat lain, jadi tidak diubah formatnya. Versi terbaru kini ditampilkan.",
    failed: "Gagal mengubah format halaman. Periksa pratinjau sebelum menyimpan.",
  },
  "pt-BR": {
    readOnly: "Esta página foi salva no formato de documento antigo, por isso o texto não pode ser editado aqui. Converta-a em uma página HTML para editá-la. Até lá, Salvar altera apenas o título, o URL e o status.",
    convert: "Converter para HTML para editar",
    confirmTitle: "Converter para HTML?",
    confirmBody: "A página passa a ser uma página HTML. Não é possível desfazer isso pelo painel de administração e a aparência pode mudar um pouco, então confira a pré-visualização depois. Se a página estiver publicada, a mudança aparece imediatamente.",
    confirm: "Converter página",
    saveFirst: "Salve as outras alterações antes de converter.",
    changedElsewhere: "Esta página foi alterada em outro lugar, por isso não foi convertida. A versão mais recente é exibida agora.",
    failed: "Falha ao converter esta página. Confira a pré-visualização antes de salvar.",
  },
  ko: {
    readOnly: "이 페이지는 이전 문서 형식으로 저장되어 있어 여기에서 본문을 편집할 수 없습니다. 편집하려면 HTML 페이지로 변환하세요. 그전까지 저장은 제목, URL, 상태만 변경합니다.",
    convert: "편집하려면 HTML로 변환",
    confirmTitle: "HTML로 변환할까요?",
    confirmBody: "이 페이지는 HTML 페이지가 됩니다. 관리자 화면에서는 되돌릴 수 없으며 모양이 조금 달라질 수 있으니 변환 후 미리보기를 확인하세요. 게시된 페이지라면 변경 사항이 바로 반영됩니다.",
    confirm: "페이지 변환",
    saveFirst: "변환하기 전에 다른 변경 사항을 저장하세요.",
    changedElsewhere: "이 페이지가 다른 곳에서 변경되어 변환하지 않았습니다. 지금은 최신 버전이 표시됩니다.",
    failed: "페이지를 변환하지 못했습니다. 저장하기 전에 미리보기를 확인하세요.",
  },
  pl: {
    readOnly: "Ta strona została zapisana w starszym formacie dokumentu, więc nie można edytować tutaj jej tekstu. Przekształć ją w stronę HTML, aby ją edytować. Do tego czasu zapis zmienia tylko tytuł, adres URL i status.",
    convert: "Przekształć na HTML, aby edytować",
    confirmTitle: "Przekształcić na HTML?",
    confirmBody: "Strona stanie się stroną HTML. Z panelu administracyjnego nie można tego cofnąć, a jej wygląd może się nieco różnić, więc sprawdź potem podgląd. Jeśli strona jest opublikowana, zmiana jest widoczna od razu.",
    confirm: "Przekształć stronę",
    saveFirst: "Przed przekształceniem zapisz pozostałe zmiany.",
    changedElsewhere: "Ta strona została zmieniona w innym miejscu, więc nie została przekształcona. Wyświetlana jest teraz najnowsza wersja.",
    failed: "Nie udało się przekształcić strony. Przed zapisaniem sprawdź podgląd.",
  },
  hu: {
    readOnly: "Ez az oldal a régebbi dokumentumformátumban lett mentve, ezért a szövege itt nem szerkeszthető. A szerkesztéshez alakítsa HTML-oldallá. Addig a mentés csak a címet, az URL-t és az állapotot módosítja.",
    convert: "Átalakítás HTML-re a szerkesztéshez",
    confirmTitle: "Átalakítja HTML-re?",
    confirmBody: "Az oldalból HTML-oldal lesz. Az adminfelületről ez nem vonható vissza, és a megjelenése kissé eltérhet, ezért utána ellenőrizze az előnézetet. Ha az oldal közzé van téve, a módosítás azonnal látható.",
    confirm: "Oldal átalakítása",
    saveFirst: "Az átalakítás előtt mentse a többi módosítást.",
    changedElsewhere: "Ezt az oldalt máshol módosították, ezért nem lett átalakítva. Most a legfrissebb változat látható.",
    failed: "Az oldal átalakítása nem sikerült. Mentés előtt ellenőrizze az előnézetet.",
  },
  fr: {
    readOnly: "Cette page a été enregistrée dans l’ancien format de document, son texte ne peut donc pas être modifié ici. Convertissez-la en page HTML pour la modifier. D’ici là, Enregistrer ne change que le titre, l’URL et le statut.",
    convert: "Convertir en HTML pour modifier",
    confirmTitle: "Convertir en HTML ?",
    confirmBody: "La page devient une page HTML. Ce n’est pas réversible depuis l’administration et son apparence peut légèrement changer, vérifiez donc ensuite l’aperçu. Si la page est publiée, le changement est visible immédiatement.",
    confirm: "Convertir la page",
    saveFirst: "Enregistrez vos autres modifications avant de convertir.",
    changedElsewhere: "Cette page a été modifiée ailleurs, elle n’a donc pas été convertie. La version la plus récente est maintenant affichée.",
    failed: "La conversion de cette page a échoué. Vérifiez l’aperçu avant d’enregistrer.",
  },
  uk: {
    readOnly: "Цю сторінку збережено в старому форматі документа, тому її текст не можна редагувати тут. Перетворіть її на HTML-сторінку, щоб редагувати. До того збереження змінює лише заголовок, URL і статус.",
    convert: "Перетворити на HTML для редагування",
    confirmTitle: "Перетворити на HTML?",
    confirmBody: "Сторінка стане HTML-сторінкою. Повернути попередній формат з панелі керування не можна, і вигляд може трохи змінитися, тож потім перевірте попередній перегляд. Якщо сторінку опубліковано, зміну видно одразу.",
    confirm: "Перетворити сторінку",
    saveFirst: "Перед перетворенням збережіть інші зміни.",
    changedElsewhere: "Цю сторінку змінено в іншому місці, тому її не перетворено. Зараз показано найновішу версію.",
    failed: "Не вдалося перетворити сторінку. Перед збереженням перевірте попередній перегляд.",
  },
  tr: {
    readOnly: "Bu sayfa eski belge biçiminde kaydedildiği için metni burada düzenlenemiyor. Düzenlemek için HTML sayfasına dönüştürün. O zamana kadar Kaydet yalnızca başlığı, URL’yi ve durumu değiştirir.",
    convert: "Düzenlemek için HTML’ye dönüştür",
    confirmTitle: "HTML’ye dönüştürülsün mü?",
    confirmBody: "Sayfa bir HTML sayfası olur. Yönetim panelinden geri alınamaz ve görünümü biraz farklı olabilir, bu yüzden sonrasında önizlemeyi kontrol edin. Sayfa yayındaysa değişiklik hemen görünür.",
    confirm: "Sayfayı dönüştür",
    saveFirst: "Dönüştürmeden önce diğer değişikliklerinizi kaydedin.",
    changedElsewhere: "Bu sayfa başka bir yerde değiştirildiği için dönüştürülmedi. Şimdi en son sürüm gösteriliyor.",
    failed: "Sayfa dönüştürülemedi. Kaydetmeden önce önizlemeyi kontrol edin.",
  },
  th: {
    readOnly: "หน้านี้บันทึกไว้ในรูปแบบเอกสารแบบเก่า จึงแก้ไขข้อความที่นี่ไม่ได้ แปลงเป็นหน้า HTML เพื่อแก้ไข ก่อนหน้านั้น การบันทึกจะเปลี่ยนเฉพาะชื่อเรื่อง URL และสถานะ",
    convert: "แปลงเป็น HTML เพื่อแก้ไข",
    confirmTitle: "แปลงเป็น HTML หรือไม่",
    confirmBody: "หน้านี้จะกลายเป็นหน้า HTML คุณเปลี่ยนกลับจากส่วนผู้ดูแลไม่ได้ และหน้าตาอาจต่างไปเล็กน้อย จึงควรตรวจสอบตัวอย่างหลังแปลง หากหน้านี้เผยแพร่อยู่ การเปลี่ยนแปลงจะแสดงทันที",
    confirm: "แปลงหน้า",
    saveFirst: "บันทึกการเปลี่ยนแปลงอื่นก่อนแปลง",
    changedElsewhere: "หน้านี้ถูกเปลี่ยนจากที่อื่น จึงไม่ได้แปลง ขณะนี้แสดงเวอร์ชันล่าสุด",
    failed: "แปลงหน้านี้ไม่สำเร็จ โปรดตรวจสอบตัวอย่างก่อนบันทึก",
  },
  hi: {
    readOnly: "यह पेज पुराने दस्तावेज़ फ़ॉर्मैट में सहेजा गया था, इसलिए इसका टेक्स्ट यहाँ संपादित नहीं किया जा सकता। संपादन के लिए इसे HTML पेज में बदलें। तब तक सहेजने से केवल शीर्षक, URL और स्थिति बदलती है।",
    convert: "संपादन के लिए HTML में बदलें",
    confirmTitle: "HTML में बदलें?",
    confirmBody: "यह पेज HTML पेज बन जाएगा। एडमिन से इसे वापस नहीं बदला जा सकता और इसका रूप थोड़ा अलग हो सकता है, इसलिए बाद में प्रीव्यू जाँचें। यदि पेज प्रकाशित है, तो बदलाव तुरंत दिखेगा।",
    confirm: "पेज बदलें",
    saveFirst: "बदलने से पहले अपने बाकी बदलाव सहेजें।",
    changedElsewhere: "यह पेज कहीं और बदला गया था, इसलिए इसे नहीं बदला गया। अब नवीनतम संस्करण दिखाया जा रहा है।",
    failed: "यह पेज बदला नहीं जा सका। सहेजने से पहले प्रीव्यू जाँचें।",
  },
  ur: {
    readOnly: "یہ صفحہ پرانے دستاویزی فارمیٹ میں محفوظ کیا گیا تھا، اس لیے اس کا متن یہاں تبدیل نہیں کیا جا سکتا۔ ترمیم کے لیے اسے HTML صفحے میں تبدیل کریں۔ تب تک محفوظ کرنے سے صرف عنوان، URL اور حالت بدلتی ہے۔",
    convert: "ترمیم کے لیے HTML میں تبدیل کریں",
    confirmTitle: "HTML میں تبدیل کریں؟",
    confirmBody: "یہ صفحہ HTML صفحہ بن جائے گا۔ ایڈمن سے اسے واپس نہیں کیا جا سکتا اور اس کی شکل کچھ مختلف ہو سکتی ہے، اس لیے بعد میں پیش نظارہ دیکھیں۔ اگر صفحہ شائع شدہ ہے تو تبدیلی فوراً نظر آئے گی۔",
    confirm: "صفحہ تبدیل کریں",
    saveFirst: "تبدیل کرنے سے پہلے اپنی دوسری تبدیلیاں محفوظ کریں۔",
    changedElsewhere: "یہ صفحہ کہیں اور تبدیل کیا گیا تھا، اس لیے اسے تبدیل نہیں کیا گیا۔ اب تازہ ترین ورژن دکھایا جا رہا ہے۔",
    failed: "یہ صفحہ تبدیل نہیں ہو سکا۔ محفوظ کرنے سے پہلے پیش نظارہ دیکھیں۔",
  },
  bn: {
    readOnly: "এই পেজটি পুরনো ডকুমেন্ট ফরম্যাটে সংরক্ষিত, তাই এর লেখা এখানে সম্পাদনা করা যাবে না। সম্পাদনা করতে এটিকে HTML পেজে রূপান্তর করুন। ততক্ষণ পর্যন্ত সংরক্ষণ করলে শুধু শিরোনাম, URL ও অবস্থা বদলায়।",
    convert: "সম্পাদনার জন্য HTML-এ রূপান্তর করুন",
    confirmTitle: "HTML-এ রূপান্তর করবেন?",
    confirmBody: "পেজটি একটি HTML পেজ হয়ে যাবে। অ্যাডমিন থেকে এটি আগের অবস্থায় ফেরানো যাবে না এবং দেখতে কিছুটা আলাদা হতে পারে, তাই পরে প্রিভিউ দেখে নিন। পেজটি প্রকাশিত থাকলে পরিবর্তন সঙ্গে সঙ্গে দেখা যাবে।",
    confirm: "পেজ রূপান্তর করুন",
    saveFirst: "রূপান্তরের আগে আপনার অন্য পরিবর্তনগুলো সংরক্ষণ করুন।",
    changedElsewhere: "এই পেজটি অন্য কোথাও বদলানো হয়েছে, তাই রূপান্তর করা হয়নি। এখন সর্বশেষ সংস্করণ দেখানো হচ্ছে।",
    failed: "পেজটি রূপান্তর করা যায়নি। সংরক্ষণের আগে প্রিভিউ দেখে নিন।",
  },
};

function pageBodyWords({ locale }: { locale: string }): Record<string, string> {
  const ids = Object.keys(PAGE_BODY_MESSAGES) as (keyof typeof PAGE_BODY_MESSAGES)[];
  return Object.fromEntries(ids.map((id) => [PAGE_BODY_MESSAGES[id], PAGE_BODY_I18N[locale]?.[id] ?? PAGE_BODY_MESSAGES[id]]));
}

const HOST_COMMON_I18N = Object.fromEntries(
  Object.entries(COMMON_I18N).map(([locale, words]) => [locale, { ...words, ...pageBodyWords({ locale }) }]),
);

/**
 * The Page editor owns its hook/error dictionary while reusing the established Posts editor
 * translator for identical editor controls.
 */
export const t = createPageEditorTranslator({ commonDictionary: HOST_COMMON_I18N }, { sharedEditorTranslator: postT });
