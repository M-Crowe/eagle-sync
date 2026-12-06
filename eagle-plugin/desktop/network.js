const os = require('os');

const VIRTUAL_ADAPTER_PATTERNS = [
  /vmware/i,
  /vmnet/i,
  /virtualbox/i,
  /vbox/i,
  /hyper-v/i,
  /vethernet/i,
  /wsl/i,
  /docker/i,
  /tailscale/i,
  /zerotier/i,
  /loopback/i,
  /teredo/i,
  /isatap/i,
  /hamachi/i,
  /npcap/i,
  /clash/i,
  /mihomo/i,
  /^meta$/i,
  /tun\d*/i,
  /tap\d*/i,
  /utun/i,
  /bridge/i
];

function isPrivateLanIPv4(ip) {
  if (!ip) return false;
  if (ip.startsWith('192.168.')) return true;
  if (ip.startsWith('10.')) return true;
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

function isLinkLocalOrTunIPv4(ip) {
  if (!ip) return false;
  if (ip.startsWith('169.254.')) return true;
  // 198.18.0.0/15 is commonly used by Clash/Mihomo TUN virtual interfaces
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
}

function isVirtualAdapterName(name) {
  return VIRTUAL_ADAPTER_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * Enumerate usable LAN IPv4 addresses, filtering loopback, link-local,
 * and common virtual network adapters.
 * @returns {Array<{ name: string, address: string, netmask: string, isPrimaryLan: boolean }>}
 */
function getLanInterfaces() {
  const raw = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(raw)) {
    if (!Array.isArray(addrs) || isVirtualAdapterName(name)) {
      continue;
    }

    for (const info of addrs) {
      const isIPv4 = info.family === 'IPv4' || info.family === 4;
      if (!isIPv4 || info.internal || isLinkLocalOrTunIPv4(info.address)) {
        continue;
      }

      candidates.push({
        name,
        address: info.address,
        netmask: info.netmask || '',
        isPrimaryLan: isPrivateLanIPv4(info.address)
      });
    }
  }

  // Sort 192.168.x.x first, then other RFC1918 LAN IPs, then everything else
  candidates.sort((a, b) => {
    const score = (item) => {
      if (item.address.startsWith('192.168.')) return 3;
      if (item.isPrimaryLan) return 2;
      return 1;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });

  return candidates;
}

function pickDefaultIp(interfaces, preferredIp) {
  if (preferredIp && interfaces.some((item) => item.address === preferredIp)) {
    return preferredIp;
  }
  return interfaces.length > 0 ? interfaces[0].address : '127.0.0.1';
}

module.exports = {
  getLanInterfaces,
  pickDefaultIp
};
