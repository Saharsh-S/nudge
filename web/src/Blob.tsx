import "./blob.css";

type Props = { thinking?: boolean; size?: number };

export function Blob({ thinking = false, size = 72 }: Props) {
  return (
    <span className="blob" data-thinking={thinking} style={{ fontSize: size }} aria-hidden="true">
      <span className="blob-body" />
      <span className="blob-eyes">
        <i />
        <i />
      </span>
    </span>
  );
}
