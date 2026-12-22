import { NextResponse } from 'next/server';
import { publicUrl } from '@/lib/http';

/** Public description of this app, read by sign-in servers that identify apps by address. */
export const dynamic = 'force-dynamic';
export const GET = () =>
  NextResponse.json({
    client_id: `${publicUrl()}/oauth/client.json`,
    client_name: 'TradingLab AI',
    client_uri: publicUrl(),
    redirect_uris: [`${publicUrl()}/api/connect/callback`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
