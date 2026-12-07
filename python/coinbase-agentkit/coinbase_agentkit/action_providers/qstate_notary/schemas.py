"""Schemas for the qstate notary action provider."""

from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

HashAlg = Literal[
    "sha256",
    "sha3-256",
    "blake2s-256",
    "blake3",
    "sha512-256",
    "sha384",
    "sha3-384",
    "sha512",
    "sha3-512",
    "blake2b-512",
]

# Hex length of a digest for each algorithm the notary accepts.
HASH_HEX_LENGTH: dict[str, int] = {
    "sha256": 64,
    "sha3-256": 64,
    "blake2s-256": 64,
    "blake3": 64,
    "sha512-256": 64,
    "sha384": 96,
    "sha3-384": 96,
    "sha512": 128,
    "sha3-512": 128,
    "blake2b-512": 128,
}


def _context_field() -> Any:
    return Field(
        default=None,
        max_length=256,
        pattern=r"^[^\r\n]*$",
        description="Optional one-line label signed with the digest, e.g. a file name or invoice number",
    )


class QstateNotaryConfig(BaseModel):
    """Configuration for the qstate notary action provider."""

    base_url: str = Field(
        default="https://qstate.tensorust.com", description="Notary base URL (https only)"
    )
    max_payment_usdc: float = Field(
        default=0.1, ge=0, description="Maximum USDC the provider pays for one call"
    )


class NotarizeHashSchema(BaseModel):
    """Input schema for notarize_hash."""

    hash: str | None = Field(
        default=None, description="Hex digest of the data, e.g. a 64-character SHA-256 digest"
    )
    text: str | None = Field(
        default=None,
        description="Text to notarize instead of a digest; hashed locally with sha256, only the digest is sent",
    )
    hash_alg: HashAlg = Field(default="sha256", description="Digest algorithm of hash")
    context: str | None = _context_field()

    @model_validator(mode="after")
    def _one_input(self) -> "NotarizeHashSchema":
        if (self.hash is None) == (self.text is None):
            raise ValueError("Give exactly one of hash or text.")
        if self.text is not None and self.hash_alg != "sha256":
            raise ValueError("text is hashed with sha256; omit hash_alg or set it to sha256.")
        return self


class NotarizeBatchSchema(BaseModel):
    """Input schema for notarize_batch."""

    hashes: list[str] = Field(
        ...,
        min_length=1,
        max_length=1000,
        description="1 to 1,000 hex digests of the same algorithm",
    )
    hash_alg: HashAlg = Field(default="sha256", description="Digest algorithm of the hashes")
    context: str | None = _context_field()


class VerifyReceiptSchema(BaseModel):
    """Input schema for verify_receipt."""

    receipt: dict[str, Any] = Field(
        ..., description="The receipt object exactly as returned by notarize_hash or notarize_batch"
    )
    item: dict[str, Any] | None = Field(
        default=None,
        description="Batch receipts only: the {hash, index, audit_path} entry of the digest to check",
    )
