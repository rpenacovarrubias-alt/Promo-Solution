-- Imágenes subidas desde el panel (Catálogo propio). Idempotente; solo agrega una tabla.
-- Aplicar en la consola de la BD (staging primero), antes de usar "Subir imágenes".

CREATE TABLE IF NOT EXISTS promo_panel."ProductMedia" (
  "id"        TEXT NOT NULL,
  "filename"  TEXT NOT NULL,
  "mimeType"  TEXT NOT NULL,
  "size"      INTEGER NOT NULL,
  "data"      BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductMedia_pkey" PRIMARY KEY ("id")
);
