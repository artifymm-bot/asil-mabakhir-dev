-- الأصيل: خصم على الصنف + كمية بالكرتونة أو القطعة
-- إضافي بالكامل: أعمدة جديدة nullable أو ليها default، والكود القديم مبيقراهاش
-- فمفيش أي تأثير على الفواتير المحفوظة قبل كده.

alter table public.products
  add column if not exists pieces_per_carton integer;

alter table public.invoice_items
  add column if not exists discount_percent numeric(5,2) not null default 0,
  add column if not exists unit text not null default 'piece',
  add column if not exists pieces_per_carton integer,
  add column if not exists quantity_pieces numeric;

alter table public.order_items
  add column if not exists unit text,
  add column if not exists quantity_pieces numeric;

comment on column public.products.pieces_per_carton is 'عدد القطع في الكرتونة الواحدة — للتحويل من كرتونة لقطعة';
comment on column public.invoice_items.discount_percent is 'خصم الصنف % (0-100) — بيتخصم من البند قبل خصم الفاتورة';
comment on column public.invoice_items.unit is 'piece أو carton — وحدة الكمية المسجلة في البند';
comment on column public.invoice_items.pieces_per_carton is 'عدد القطع في الكرتونة وقت حفظ الفاتورة';
comment on column public.invoice_items.quantity_pieces is 'إجمالي القطع اللي البند بيمثلها';
comment on column public.order_items.unit is 'وحدة الكمية في طلب التحضير';
comment on column public.order_items.quantity_pieces is 'إجمالي القطع في طلب التحضير';
