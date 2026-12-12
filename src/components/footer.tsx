import React, { useState } from 'react';
import { SiGithub, SiX, SiBitcoin, SiDiscord } from 'react-icons/si';

const Footer = () => {
  const [year] = useState<number>(() => new Date().getFullYear());

  return (
    <footer className="border-t border-[#1e3a5f]/50 bg-gradient-to-r from-[#0a0f1a] via-[#0d1421] to-[#0a0f1a]">
      <div className="container-full mx-auto flex items-center justify-center px-4 py-4 text-gray-400">
        {/* Wraps onto a second line on narrow screens; the separators show only on one line. */}
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm">
          <span className="font-medium whitespace-nowrap">
            &copy; 2024-{year} VirBiCoin Foundation
          </span>
          <span className="hidden text-[#1e3a5f] sm:inline">|</span>
          <a
            href="https://github.com/virbicoin/vbc-stats"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 transition-all duration-200 hover:bg-blue-500/10 hover:text-blue-400"
          >
            <SiGithub className="h-4 w-4" />
            <span>vbc-stats</span>
          </a>
          <span className="hidden text-[#1e3a5f] sm:inline">|</span>
          <a
            href="https://x.com/VirBiCoin"
            target="_blank"
            rel="noopener noreferrer"
            title="VirBiCoin on X"
            aria-label="VirBiCoin on X"
            className="rounded-md p-2 transition-all duration-200 hover:bg-blue-500/10 hover:text-blue-400"
          >
            <SiX className="h-4 w-4" />
          </a>
          <a
            href="https://bitcointalk.org/index.php?topic=5546988.0"
            target="_blank"
            rel="noopener noreferrer"
            title="VirBiCoin on Bitcointalk"
            aria-label="VirBiCoin on Bitcointalk"
            className="rounded-md p-2 transition-all duration-200 hover:bg-blue-500/10 hover:text-blue-400"
          >
            <SiBitcoin className="h-4 w-4" />
          </a>
          <a
            href="https://discord.virbicoin.com"
            target="_blank"
            rel="noopener noreferrer"
            title="VirBiCoin Discord"
            aria-label="VirBiCoin Discord"
            className="rounded-md p-2 transition-all duration-200 hover:bg-blue-500/10 hover:text-blue-400"
          >
            <SiDiscord className="h-4 w-4" />
          </a>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
