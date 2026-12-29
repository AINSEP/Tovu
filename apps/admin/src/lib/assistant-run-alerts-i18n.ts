import { createDictionaryTranslator } from "@jini-ai/core/text";
import { COMMON_I18N } from "./i18n-common";

/** Text of the end-of-run desktop notification; English is the key. */
const RUN_ALERTS_DICT: Record<string, Record<string, string>> = {
  es: {
    "Assistant finished": "El asistente ha terminado",
    "Your request is done.": "Tu solicitud está lista.",
    "Assistant could not finish": "El asistente no pudo terminar",
    "Open the chat to see what happened.": "Abre el chat para ver qué ha pasado.",
  },
  de: {
    "Assistant finished": "Assistent ist fertig",
    "Your request is done.": "Ihre Anfrage ist erledigt.",
    "Assistant could not finish": "Assistent konnte nicht fertig werden",
    "Open the chat to see what happened.": "Öffnen Sie den Chat, um zu sehen, was passiert ist.",
  },
  it: {
    "Assistant finished": "L'assistente ha finito",
    "Your request is done.": "La tua richiesta è completata.",
    "Assistant could not finish": "L'assistente non è riuscito a finire",
    "Open the chat to see what happened.": "Apri la chat per vedere cosa è successo.",
  },
  "zh-CN": {
    "Assistant finished": "助手已完成",
    "Your request is done.": "您的请求已处理完毕。",
    "Assistant could not finish": "助手未能完成",
    "Open the chat to see what happened.": "打开聊天查看发生了什么。",
  },
  "zh-TW": {
    "Assistant finished": "助理已完成",
    "Your request is done.": "您的要求已處理完畢。",
    "Assistant could not finish": "助理未能完成",
    "Open the chat to see what happened.": "開啟聊天查看發生了什麼事。",
  },
  ar: {
    "Assistant finished": "انتهى المساعد",
    "Your request is done.": "تم تنفيذ طلبك.",
    "Assistant could not finish": "تعذّر على المساعد الإكمال",
    "Open the chat to see what happened.": "افتح المحادثة لمعرفة ما حدث.",
  },
  fa: {
    "Assistant finished": "دستیار کار را تمام کرد",
    "Your request is done.": "درخواست شما انجام شد.",
    "Assistant could not finish": "دستیار نتوانست کار را تمام کند",
    "Open the chat to see what happened.": "گفتگو را باز کنید تا ببینید چه شده است.",
  },
  ru: {
    "Assistant finished": "Ассистент закончил",
    "Your request is done.": "Ваш запрос выполнен.",
    "Assistant could not finish": "Ассистент не смог завершить",
    "Open the chat to see what happened.": "Откройте чат, чтобы узнать, что произошло.",
  },
  ja: {
    "Assistant finished": "アシスタントが完了しました",
    "Your request is done.": "リクエストの処理が終わりました。",
    "Assistant could not finish": "アシスタントは完了できませんでした",
    "Open the chat to see what happened.": "チャットを開いて状況を確認してください。",
  },
  id: {
    "Assistant finished": "Asisten sudah selesai",
    "Your request is done.": "Permintaan Anda sudah dikerjakan.",
    "Assistant could not finish": "Asisten tidak dapat menyelesaikan",
    "Open the chat to see what happened.": "Buka obrolan untuk melihat apa yang terjadi.",
  },
  "pt-BR": {
    "Assistant finished": "O assistente terminou",
    "Your request is done.": "Seu pedido está pronto.",
    "Assistant could not finish": "O assistente não conseguiu terminar",
    "Open the chat to see what happened.": "Abra o chat para ver o que aconteceu.",
  },
  ko: {
    "Assistant finished": "어시스턴트가 완료했습니다",
    "Your request is done.": "요청이 처리되었습니다.",
    "Assistant could not finish": "어시스턴트가 완료하지 못했습니다",
    "Open the chat to see what happened.": "채팅을 열어 무슨 일이 있었는지 확인하세요.",
  },
  pl: {
    "Assistant finished": "Asystent skończył",
    "Your request is done.": "Twoja prośba została wykonana.",
    "Assistant could not finish": "Asystent nie mógł dokończyć",
    "Open the chat to see what happened.": "Otwórz czat, aby zobaczyć, co się stało.",
  },
  hu: {
    "Assistant finished": "Az asszisztens végzett",
    "Your request is done.": "A kérése elkészült.",
    "Assistant could not finish": "Az asszisztens nem tudta befejezni",
    "Open the chat to see what happened.": "Nyissa meg a csevegést, hogy lássa, mi történt.",
  },
  fr: {
    "Assistant finished": "L'assistant a terminé",
    "Your request is done.": "Votre demande est traitée.",
    "Assistant could not finish": "L'assistant n'a pas pu terminer",
    "Open the chat to see what happened.": "Ouvrez la discussion pour voir ce qui s'est passé.",
  },
  uk: {
    "Assistant finished": "Асистент закінчив",
    "Your request is done.": "Ваш запит виконано.",
    "Assistant could not finish": "Асистент не зміг завершити",
    "Open the chat to see what happened.": "Відкрийте чат, щоб побачити, що сталося.",
  },
  tr: {
    "Assistant finished": "Asistan bitirdi",
    "Your request is done.": "İsteğiniz tamamlandı.",
    "Assistant could not finish": "Asistan bitiremedi",
    "Open the chat to see what happened.": "Ne olduğunu görmek için sohbeti açın.",
  },
  th: {
    "Assistant finished": "ผู้ช่วยทำเสร็จแล้ว",
    "Your request is done.": "คำขอของคุณเสร็จเรียบร้อย",
    "Assistant could not finish": "ผู้ช่วยทำไม่สำเร็จ",
    "Open the chat to see what happened.": "เปิดแชตเพื่อดูว่าเกิดอะไรขึ้น",
  },
  hi: {
    "Assistant finished": "सहायक ने काम पूरा किया",
    "Your request is done.": "आपका अनुरोध पूरा हो गया है।",
    "Assistant could not finish": "सहायक काम पूरा नहीं कर सका",
    "Open the chat to see what happened.": "क्या हुआ, यह देखने के लिए चैट खोलें।",
  },
  ur: {
    "Assistant finished": "معاون نے کام مکمل کر لیا",
    "Your request is done.": "آپ کی درخواست پوری ہو گئی ہے۔",
    "Assistant could not finish": "معاون کام مکمل نہ کر سکا",
    "Open the chat to see what happened.": "کیا ہوا، دیکھنے کے لیے چیٹ کھولیں۔",
  },
  bn: {
    "Assistant finished": "সহকারী কাজ শেষ করেছে",
    "Your request is done.": "আপনার অনুরোধ সম্পন্ন হয়েছে।",
    "Assistant could not finish": "সহকারী কাজ শেষ করতে পারেনি",
    "Open the chat to see what happened.": "কী হয়েছে দেখতে চ্যাট খুলুন।",
  },
};

/** The only reader of the dictionary above; shared words fall back to `COMMON_I18N`. */
export const t = createDictionaryTranslator({ featureDictionary: RUN_ALERTS_DICT }, { commonDictionary: COMMON_I18N });
