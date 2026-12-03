-- 为笔记表补充标题与手动排序字段。
-- title：笔记标题，新增时默认取正文首行自动生成，支持后续手动编辑。
-- weigh：手动排序权重，默认 0，与 sites/categories 保持一致；更大的值更靠前。
ALTER TABLE notes ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE notes ADD COLUMN weigh INTEGER NOT NULL DEFAULT 0;
