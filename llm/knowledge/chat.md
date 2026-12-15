# SİMART fact sheet: "Mesajlar" (teacher messaging)

Source of truth: the code as of 2026-12-14.
- Backend: `backend/internal/chat/service.go`, `handlers.go`, `model.go`, `notify.go`, `migrations/0001_chat.sql`
- Frontend: `frontend/src/components/chat/ChatView.tsx`, `ChatModals.tsx`, `frontend/src/lib/chatService.ts`,
  `frontend/src/pages/MessagesPage.tsx`, `TeacherMessagesPage.tsx`, `ParentMessagesPage.tsx`,
  `frontend/src/components/Sidebar.tsx`, `frontend/src/components/TeacherShell.tsx`, `frontend/src/data/sidebarNav.json`, `frontend/src/App.tsx`

Azerbaijani UI text is quoted exactly as it appears in the code.

---

## 1. Overview

"Mesajlar" lets a teacher and their students write to each other. There are two kinds of conversation:
- **Direct chat** (`direct`): one teacher and one student.
- **Group** (`group`): one teacher and up to 100 students that teacher picked from their own classes.

Who uses it:

| Who | Where | Nav label | Page title / subtitle |
|---|---|---|---|
| Teacher | `/muellim/mesajlar` (teacher panel) | "Mesajlar" (`TeacherShell.tsx`) | "Mesajlar" / "Şagirdlərlə yazışma və sinif qrupları" |
| Child (student) | `/mesajlar` (family app, child side) | "Mesajlar" (`sidebarNav.json`, `childOnly`) | "Mesajlar" / "Müəllimlərinlə və sinif qruplarınla yazış" |
| Parent | `/usaq-mesajlari` (family app, behind the parent PIN, `RequireParentAuth`) | "Uşaq Mesajları" (`parentOnly`) | "Uşaq Mesajları" / "Uşağınızın müəllimləri və sinif qrupları ilə yazışması" |

There is no admin view of chats.

The page has two parts: the conversation list on the left and the open chat on the right. On a phone only one shows at a time, and a back arrow ("Geri") returns to the list (`ChatView.tsx`). With nothing selected, the right side says "Mesajları görmək üçün soldan söhbət seçin."

## 2. Who can message whom (the class rule)

- **A teacher and a student can talk only while the student is in one of that teacher's classes.** The server checks this on every request. It reads the exam service's `classes`/`class_members`, and a deleted class doesn't count (`linkedSQL` in `service.go`).
- A child joins a class when a parent enters the class's join code in "Tənzimləmələr" ("Siniflər və imtahanlar" card, `components/exam/ClassesCard.tsx`).
- **Direct chats are always teacher ↔ student.** A student can't open a private chat with another student. Students meet each other only in groups a teacher made.
- A teacher can start a direct chat with any student in their classes. A student can start one with any teacher of their classes.
- The child side needs a real backend child profile. For a local-only child, `/mesajlar` shows: "Mesajlar qeydiyyatdan keçmiş uşaq profili üçündür. Valideyn hesabı ilə daxil olun." (`MessagesPage.tsx`)
- If a teacher's account is deactivated, their conversations no longer show for students (`handlers.go`, `JOIN teachers t ... AND NOT t.is_deleted`).

### Starting a direct chat (teacher or student), step by step
1. Click **"Yeni söhbət"**. The **"Yeni söhbət"** modal opens.
2. Search with **"Şagird axtar"** (teacher) or **"Müəllim axtar"** (student). Each person shows their class name(s) underneath.
3. Click a name. While it opens, the row shows "Açılır...".
4. The chat opens. With no messages yet, it says "Hələ mesaj yoxdur. İlk mesajı siz yazın 👋".
5. Opening the same person again returns the same chat: there is exactly one direct chat per teacher–student pair (unique index in `0001_chat.sql`).

A new direct chat with no messages **is not shown in the conversation list** until its first message is sent. The person who opened it still sees it while it is open (`handlers.go`, `conversations`).

Empty states in the "Yeni söhbət" modal:
- Teacher with no students: "Siniflərinizdə hələ şagird yoxdur. Valideynlər sinif kodu ilə qoşulduqdan sonra burada görünəcəklər."
- Student in no class: "Hələ heç bir sinfə qoşulmamısınız. Valideyniniz Tənzimləmələrdə sinif kodunu daxil edə bilər."
- No search match: "Heç kim tapılmadı."

## 3. Sending messages

- Type in the box with the placeholder **"Mesaj yazın"**, then press **Enter** or the send button ("Göndər"). **Shift+Enter** adds a new line (`ChatView.tsx`, `Composer`).
- **Length:** at most **2000 characters**, counted after trimming spaces at the start and end.
  - Server check: `maxBodyRunes = 2000` in `model.go`.
  - Frontend: the textarea has `maxLength` 2000 (`MAX_MESSAGE_LENGTH` in `chatService.ts`). A countdown of remaining characters appears once fewer than 200 are left.
- **Empty messages** are refused, and the send button is disabled while the box is empty.
- **Rate limit:** 30 messages per minute per sender (teacher, or each child), counted in fixed one-minute windows (`ratelimit.New(30, time.Minute)` in `service.go`).
- Messages appear live for the other side without a reload (section 9).
- **Paging:** a chat loads the newest 50 messages (`messagePage = 50` in `model.go`). The **"Əvvəlki mesajlar"** button loads older ones.
- **Display details:**
  - Day separators read "Bu gün", "Dünən", or a date such as "3 dekabr" (the year is added if it isn't the current year).
  - Every message shows its time as HH:MM.
  - In a group, the sender's name appears above their messages. The teacher's name is followed by " · Müəllim".
- **List preview:**
  - your own last message shows as "Siz: …";
  - in a group, the sender's first name comes first;
  - an empty group shows "N şagird";
  - an empty chat shows "Hələ mesaj yoxdur".
- The **"Söhbət axtar"** box filters the conversation list by name. If nothing matches: "Heç nə tapılmadı."

## 4. Groups (teacher only)

Only a teacher can create, edit or delete a group. Students can't create groups.

### Creating a group, step by step
1. On `/muellim/mesajlar`, click **"Yeni qrup"**. The **"Yeni qrup"** modal opens.
2. Fill in **"Qrupun adı"**: 1–60 characters (`maxTitleRunes = 60`, `model.go`).
3. Optionally turn on the switch **"Yalnız müəllim yaza bilər"**. Its hint reads "Elanlar üçün: şagirdlər mesajları oxuyur, amma yaza bilmir."
4. Under **"Şagirdlər"**, choose students:
   - a class chip such as "+ 5A (12)" adds the whole class, and clicking it again ("✓ 5A (12)") removes the whole class;
   - or tick students one by one, using the **"Şagird axtar"** search.
   - A counter shows "N seçilib".
5. Click **"Qrupu yarat"**. The success toast is "Qrup yaradıldı."

The "Qrupu yarat" button stays disabled until there is a name and at least one student.

### Group rules
- At least 1 and at most **100** students (`maxGroupSize = 100`, `model.go`).
- Only students currently in the teacher's own classes can be added (server check in `checkGroup`).
- Duplicate students are ignored.

### Editing a group
1. In an open group, click the pencil (**"Qrupu redaktə et"**).
2. Change the name, the "Yalnız müəllim yaza bilər" switch, or the students.
3. Click **"Yadda saxla"**. The toast is "Qrup yeniləndi."

A student taken out of the group stops seeing it.

### Deleting a group
1. Click the trash icon (**"Qrupu sil"**).
2. Confirm in the **"Qrupu sil"** popup, which says: "\"<ad>\" qrupu və bütün mesajları şagirdlər üçün də silinəcək."
3. Click **"Sil"** (or cancel with **"Ləğv et"**). The toast is "Qrup silindi."

There is no restore button. On the server it is a soft delete (`is_deleted`).

### "Yalnız müəllim yaza bilər" (announcement groups)
- When the switch is on, students can read the group but not write in it.
- The header shows a lock icon.
- Instead of the message box, students see: "Bu qrupda yalnız müəllim yaza bilər."
- If a student tries to send anyway, the server answers 403 with the same text (`handlers.go`, `sendMessage`).
- Direct chats never have this setting.

The group header subtitle lists members' first names. For students it lists the teacher's name first. A group with no members shows "Qrupda şagird yoxdur".

## 5. Removing messages (teacher moderation)

- **Only the teacher** can remove messages. They can remove any message in their own conversations: their own messages and students' messages, in direct chats and in groups (`deleteMessage` in `handlers.go`).
- How: hover a message (on phones the button is always faintly visible) and click the trash icon (**"Mesajı sil"**). The **"Mesajı sil"** popup says: "Mesaj hamı üçün silinəcək; yerində “Mesaj silindi” görünəcək." Then click **"Sil"**.
- The message stays in place as **"Mesaj silindi"** (in italics), for everyone. Its text is never sent again by the server. Removed messages don't count as unread and don't get read ticks.
- **Students can't delete anything**, not even their own messages. Parents can't either.

## 6. Read marks (✓ / ✓✓) and unread badges

- **Read positions:** each participant (the teacher, and each student) has a read position per conversation. A chat counts as read when it is open on screen and the browser tab is visible (`ChatView.tsx`). Your own sent message counts as read for you.
- **Ticks on your own messages:**
  - ✓ ("Göndərilib") = sent.
  - ✓✓ ("Oxunub", shown green) = read.
  - In a group, ✓✓ appears only once **everyone else** in it has read the message: the teacher and all current student members. It is the minimum over all of them (`othersRead`).
- **Unread counts:**
  - The conversation list shows a count badge next to each conversation with unread messages ("99+" above 99). The time of the last message is highlighted.
  - The navigation item "Mesajlar" shows the total in a red badge, for the teacher (`TeacherShell.tsx`) and for the child (`Sidebar.tsx`).
  - For a teacher, only students' messages count as unread. For a student, everyone else's messages count. Removed messages never count.
- The child's red badge appears only in a child session, not when a parent is logged into the parent area (`useChildUnread(!authedAsParent)`).

## 7. When a student leaves a class (or is removed)

A student leaves a class in one of three ways:
- a parent clicks **"Çıx"** in the "Tənzimləmələr" card "Siniflər və imtahanlar" (toast: "\"<sinif>\" sinfindən çıxıldı.");
- the teacher clicks **"Sinifdən çıxar"** on the classes page;
- the teacher deletes the class.

If the student is still in another class of the same teacher, nothing changes. Otherwise:
- **For the student:** every chat with that teacher (the direct chat and that teacher's groups) disappears from their list, and opening one gives "Söhbət tapılmadı." (404). The student can no longer start a chat with that teacher. If they try, the server says "Bu müəllimin sinfində deyilsiniz."
- **For the teacher, direct chat:** the chat stays visible with its old messages, but it becomes read-only. Instead of the message box the teacher sees: "Şagird artıq siniflərinizdə deyil; köhnə mesajlar görünür." Sending gives 409 "Bu şagird artıq siniflərinizdə deyil."
- **For the teacher, groups:** the student silently drops out of the member list. Their old messages stay in the group.
- **If the student rejoins** one of the teacher's classes, the old direct chat and the groups they were still listed in become visible again, with the history (`chat_members` rows aren't deleted on leaving).
  - Uncertain: this follows from the code, but it isn't documented or tested.
- Messages are never deleted when a student leaves.

## 8. The parent's read-only view ("Uşaq Mesajları")

- **Where:** `/usaq-mesajlari`, in the parent area, which needs the parent PIN. The nav label is "Uşaq Mesajları".
- **Several children:** if the family has more than one child with a backend profile, a child picker (a select labelled "Uşaq") appears at the top right.
- **What the parent sees:** the same conversation list and chats as the child.
- **What the parent can't do:**
  - there is no "Yeni söhbət" button and no message box;
  - no group editing and no removing messages;
  - at the bottom of a chat: "Valideyn baxışı: mesajları yalnız oxuya bilərsiniz."
- **Viewing never marks messages as read.** The child's unread counts and the teacher's ✓✓ ticks are unchanged by a parent reading. The per-conversation unread badges are hidden in this view.
- **Empty states:**
  - no chats: "Uşağınızın hələ mesajı yoxdur.";
  - an empty chat: "Bu söhbətdə hələ mesaj yoxdur.";
  - no backend child: "Mesajlar qeydiyyatdan keçmiş uşaq profilləri üçündür."
- Technical note: read-only is enforced by the frontend, not the server. Parent and child use the same family token, and the server can't tell them apart (package comment in `service.go`).

## 9. Live updates and connection

- New messages, read ticks and group changes arrive without reloading the page. The app keeps a long-poll open (`GET .../sync?after=<version>`, waiting up to 25 seconds).
- If the connection drops, a banner shows "Bağlantı kəsildi, yenidən qoşulur…" (`ConnectionBanner.tsx`). The app retries every 2 seconds, or at once when the browser comes back online.
- Actions taken while offline fail with "İnternet bağlantısı yoxdur. Bağlantı bərpa olunanda yenidən cəhd edin." (`lib/net.ts`).
- Messages are stored in the database, so a server restart loses no messages. The live-update state is in memory, and clients just reload.

## 10. Errors (exact texts)

| Situation | Status | Text | Source |
|---|---|---|---|
| Empty message | 400 | "Mesaj boş ola bilməz." | `model.go` |
| Message over 2000 characters | 400 | "Mesaj ən çox 2000 simvol ola bilər." | `model.go` |
| More than 30 messages in a minute | 429 | "Çox tez-tez yazırsınız. Bir az gözləyin." | `handlers.go` |
| Student writes in a teacher-only group | 403 | "Bu qrupda yalnız müəllim yaza bilər." | `handlers.go` |
| Teacher writes to a student no longer in their classes | 409 | "Bu şagird artıq siniflərinizdə deyil." | `handlers.go` |
| Teacher opens a chat with a student not in their classes | 403 | "Bu şagird siniflərinizdə deyil." | `handlers.go` |
| Student opens a chat with a teacher whose class they aren't in | 403 | "Bu müəllimin sinfində deyilsiniz." | `handlers.go` |
| Nobody chosen when opening a chat | 400 | "Kiminlə yazışmaq istədiyinizi seçin." | `handlers.go` |
| Conversation not visible or doesn't exist | 404 | "Söhbət tapılmadı." | `handlers.go` |
| Group name empty or over 60 characters | 400 | "Qrupun adı 1–60 simvol olmalıdır." | `model.go` |
| Group with no students | 400 | "Qrupa ən azı bir şagird əlavə edin." | `model.go` |
| Group with over 100 students | 400 | "Qrupda ən çox 100 şagird ola bilər." | `model.go` |
| Adding a student not in the teacher's classes | 400 | "Yalnız siniflərinizdəki şagirdləri əlavə edə bilərsiniz." | `handlers.go` |
| Group not found (edit/delete) | 404 | "Qrup tapılmadı." | `handlers.go` |
| Message not found or already removed | 404 | "Mesaj tapılmadı." | `handlers.go` |
| Unknown child | 404 | "Uşaq tapılmadı." | `service.go` |
| Wrong token or another family's child | 403, no text | the frontend shows "Əlaqə alınmadı." | `service.go`, `chatService.ts` |
| Offline | — | "İnternet bağlantısı yoxdur. Bağlantı bərpa olunanda yenidən cəhd edin." | `lib/net.ts` |

## 11. What the app does NOT do

- **No pictures, files, voice messages or stickers.** Text only; emoji work because they are ordinary text characters.
- **No editing** of a sent message.
- **Students can't delete** their own (or anyone's) messages. Only the teacher removes messages.
- **No student-to-student private chats.** Students can't create groups either.
- **No parent-to-teacher messaging.** The parent can only read the child's chats.
- No typing indicators and no "online"/"last seen" status.
- No push or email notifications. Unread counts show only inside the app.
- No admin access to chats.
- No restoring a deleted group or a removed message.
- No leaving a group by the student. Only the teacher changes the members, or the student leaves the class.
- No chats with teachers outside the child's classes.

## 12. Differences from CLAUDE.md (the code wins)

- CLAUDE.md says "Text and emoji only". The code has no separate emoji feature (no emoji picker in the composer). Emoji are accepted as normal text characters.
- CLAUDE.md says parents read "read-only". The server doesn't enforce this, only the frontend does: the parent view uses the child's family token. The UI gives a parent no way to write.
- Not in CLAUDE.md:
  - the 2000-character limit;
  - the 30 messages per minute limit;
  - the 60-character group name and the 100-student group limit;
  - that an empty direct chat isn't listed until its first message;
  - that a student who rejoins a class sees the old chats again.

## 13. Sample questions and answers

1. **Q (child):** Sinif yoldaşıma şəxsi mesaj yaza bilərəmmi?
   **A:** Xeyr. Şəxsi söhbət yalnız müəllimlə mümkündür. Sinif yoldaşlarınla yalnız müəllimin yaratdığı qruplarda yaza bilərsən.

2. **Q (child):** Müəllimimə necə yazım?
   **A:** "Mesajlar" bölməsində "Yeni söhbət" düyməsinə bas, müəllimini seç və mesajını yaz. Müəllim siyahıda yalnız onun sinfindəsənsə görünür.

3. **Q (child):** Qrupda niyə yaza bilmirəm?
   **A:** Müəllim bu qrup üçün "Yalnız müəllim yaza bilər" seçimini açıb. Mesajları oxuya bilərsən, amma yaza bilməzsən.

4. **Q (child):** Göndərdiyim mesajı silə və ya düzəldə bilərəmmi?
   **A:** Xeyr. Şagirdlər mesajı silə və ya redaktə edə bilmir. Mesajları yalnız müəllim silə bilər.

5. **Q (teacher):** Qrupu necə yaradım?
   **A:** "Mesajlar" səhifəsində "Yeni qrup" düyməsinə basın. Sonra qrupun adını yazın (1–60 simvol) və şagirdləri seçin: sinif düyməsi bütün sinfi əlavə edir. Sonda "Qrupu yarat" düyməsinə basın. Qrupda ən çox 100 şagird ola bilər.

6. **Q (teacher):** Şagird sinifdən çıxdı. Onunla yazışmam nə oldu?
   **A:** Köhnə mesajlar sizdə görünür, amma artıq yaza bilməzsiniz ("Şagird artıq siniflərinizdə deyil; köhnə mesajlar görünür."). Şagird isə bu söhbətləri artıq görmür.

7. **Q (parent):** Uşağımın mesajlarını oxuya bilərəmmi? Oxusam, uşaq bunu bilər?
   **A:** Bəli, valideyn bölməsində (PIN ilə) "Uşaq Mesajları" səhifəsində oxuya bilərsiniz. Siz oxuyanda mesajlar oxunmuş sayılmır, ona görə uşağın oxunmamış mesajları dəyişmir. Yazmaq mümkün deyil.

8. **Q (any):** Şəkil və ya fayl göndərmək olarmı?
   **A:** Xeyr, yalnız mətn və emoji göndərmək olar. Bir mesaj ən çox 2000 simvol ola bilər.

9. **Q (any):** Mesajın yanındakı bir və iki işarə nə deməkdir?
   **A:** Bir işarə (✓) mesajın göndərildiyini göstərir. İki yaşıl işarə (✓✓) mesajın oxunduğunu göstərir. Qrupda iki işarə yalnız qrupdakı hamı oxuyandan sonra görünür.

10. **Q (child):** "Çox tez-tez yazırsınız. Bir az gözləyin." nə deməkdir?
    **A:** Bir dəqiqədə 30-dan çox mesaj göndərmisən. Bir az gözlə, sonra yenidən yaz.

11. **Q (parent):** Uşağım müəlliminə yaza bilmir, siyahıda müəllim yoxdur. Niyə?
    **A:** Uşaq həmin müəllimin sinfində deyil. Tənzimləmələrdə "Siniflər və imtahanlar" kartında müəllimin verdiyi sinif kodunu daxil edin.
