import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "randianClip",
    short_name: "randianClip",
    start_url: "/start",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [192, 512].map((size) => ({
      src: `/randian-${size}.png`,
      sizes: `${size}x${size}`,
      type: "image/png",
    })),
  };
}
