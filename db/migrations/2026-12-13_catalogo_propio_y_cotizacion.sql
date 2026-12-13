-- Catálogo propio (Promosolution) + mejoras de cotización de Julio (13 dic 2026).
-- Idempotente: se puede correr más de una vez. No borra ni modifica datos existentes.
-- Aplicar en la consola de la BD (staging primero), ANTES de desplegar el código que lo usa.

BEGIN;

-- Ficha de catálogo propio
ALTER TABLE promo_panel."Product" ADD COLUMN IF NOT EXISTS "printArea" TEXT;
ALTER TABLE promo_panel."Product" ADD COLUMN IF NOT EXISTS "suggestedTechniques" TEXT;

-- Color / talla / indicaciones por línea de cotización
ALTER TABLE promo_panel."QuoteItem" ADD COLUMN IF NOT EXISTS "colorName" TEXT;
ALTER TABLE promo_panel."QuoteItem" ADD COLUMN IF NOT EXISTS "size" TEXT;
ALTER TABLE promo_panel."QuoteItem" ADD COLUMN IF NOT EXISTS "notes" TEXT;

-- Pendientes de Julio para el equipo (escalar a humano / vacíos de conocimiento)
DO $$ BEGIN
  CREATE TYPE promo_panel."EscalationKind" AS ENUM ('HUMAN', 'GAP');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE promo_panel."EscalationStatus" AS ENUM ('OPEN', 'RESOLVED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS promo_panel."JulioEscalation" (
  "id"           TEXT NOT NULL,
  "kind"         promo_panel."EscalationKind" NOT NULL,
  "status"       promo_panel."EscalationStatus" NOT NULL DEFAULT 'OPEN',
  "sessionId"    TEXT NOT NULL,
  "channel"      promo_panel."Channel" NOT NULL,
  "summary"      TEXT NOT NULL,
  "contactName"  TEXT,
  "contactPhone" TEXT,
  "contactEmail" TEXT,
  "transcript"   TEXT,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt"   TIMESTAMP(3),
  CONSTRAINT "JulioEscalation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "JulioEscalation_status_createdAt_idx"
  ON promo_panel."JulioEscalation" ("status", "createdAt");

COMMIT;
