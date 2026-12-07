-- 意見の種類に「選択肢がおかしい」を追加し、問題の情報（出ていた選択肢）を入れられるよう context を 600 字まで広げる
alter table public.feedback
  drop constraint feedback_kind_check,
  add constraint feedback_kind_check check (kind in ('bug', 'hard', 'want', 'other', 'choices')),
  drop constraint feedback_context_check,
  add constraint feedback_context_check check (context is null or char_length(context) <= 600);
