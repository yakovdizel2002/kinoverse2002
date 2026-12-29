"use client";

import { useState, type ComponentPropsWithoutRef } from "react";

type Props = ComponentPropsWithoutRef<"img"> & {
  fallbackSrc?: string;
  variant?: "poster" | "portrait";
};

export default function ArtworkImage(props: Props) {
  return <ArtworkSource key={JSON.stringify([props.src, props.srcSet, props.fallbackSrc])} {...props} />;
}

function ArtworkSource({
  variant = "poster",
  fallbackSrc,
  src,
  srcSet,
  onError,
  ...props
}: Props) {
  const [step, setStep] = useState(0);
  const wide = props.className === "scene" || props.className === "wide";
  const primary = step === 0 && Boolean(src);
  const candidate = primary ? src : step < (src ? 2 : 1) ? fallbackSrc : undefined;
  const placeholder = !candidate;
  const next = () => setStep(step + 1);

  return (
    <img
      decoding="async"
      width={wide ? 1600 : variant === "portrait" ? 185 : 342}
      height={wide ? 900 : variant === "portrait" ? 185 : 513}
      {...props}
      key={step}
      src={candidate || "/artwork/" + variant + "-placeholder.svg"}
      srcSet={primary ? srcSet : undefined}
      ref={(img) => {
        if (!placeholder && img?.complete && !img.naturalWidth) next();
      }}
      onError={placeholder ? undefined : (event) => {
        next();
        onError?.(event);
      }}
    />
  );
}
