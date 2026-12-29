const version = '158.0.8127.107';
const file = `ungoogled-chromium_${version}-1.1_windows_x64.zip`;

/** A única versão que o programa baixa. Hash e motivos em README.md, nesta pasta. */
export const RELEASE = {
  version,
  url: `https://github.com/adryfish/fingerprint-chromium/releases/download/${version}/${file}`,
  sha256: 'c075b5a28cb07cf1729bd3d85768c8839b839b4202d70e50a030ac41b367056f',
  size: 219185550,
};
