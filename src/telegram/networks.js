'use strict';

// Amounts in the shared wallet always use 18 decimals, regardless of the source token.
const WALLET_DECIMALS = 18;
const LEGACY_BSC_ID = 56;
const NETWORKS = Object.freeze([
    Object.freeze({
        chainId: 1, name: 'Ethereum Mainnet', standard: 'ERC-20',
        tokenContract: '0xdac17f958d2ee523a2206206994597c13d831ec7', tokenDecimals: 6,
        explorer: 'https://etherscan.io', confirmationsEnv: 'ETH_CONFIRMATIONS', confirmations: 15,
    }),
    Object.freeze({
        chainId: LEGACY_BSC_ID, name: 'BNB Smart Chain Mainnet', standard: 'BEP-20',
        tokenContract: '0x55d398326f99059ff775485246999027b3197955', tokenDecimals: 18,
        explorer: 'https://bscscan.com', confirmationsEnv: 'BSC_CONFIRMATIONS', confirmations: 15,
    }),
]);

function getNetwork(chainId) {
    return NETWORKS.find((network) => network.chainId === Number(chainId)) ?? null;
}

function networkDetails(row) {
    const network = getNetwork(row.chain_id);
    return { ...row, network_name: network?.name ?? 'Chain ' + row.chain_id, explorer: network?.explorer ?? null };
}

module.exports = { LEGACY_BSC_ID, NETWORKS, WALLET_DECIMALS, getNetwork, networkDetails };
