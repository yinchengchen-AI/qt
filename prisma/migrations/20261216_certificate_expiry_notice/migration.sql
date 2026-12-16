CREATE TABLE "CertificateExpiryNotice" (
    "id"            TEXT                         NOT NULL,
    "certificateId" TEXT                         NOT NULL,
    "threshold"     INTEGER                      NOT NULL,
    "sentAt"        TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CertificateExpiryNotice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CertificateExpiryNotice_certificateId_threshold_key"
  ON "CertificateExpiryNotice"("certificateId", "threshold");
CREATE INDEX "CertificateExpiryNotice_certificateId_idx"
  ON "CertificateExpiryNotice"("certificateId");
CREATE INDEX "CertificateExpiryNotice_sentAt_idx"
  ON "CertificateExpiryNotice"("sentAt");

GRANT ALL ON TABLE "CertificateExpiryNotice" TO qt_app;
