/** Provider interfaces (build pack 06 "Pluggable providers"). Adapters live behind these. */

export type MessageStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed';

export interface SendResult {
  id: string;
  status: 'queued' | 'sent';
}

export interface MessageCallback {
  id: string;
  status: MessageStatus;
  raw?: unknown;
}

export interface CallbackRequest {
  headers: Record<string, string | undefined>;
  body: unknown;
}

export interface MessagingProvider {
  /** Send a provider-neutral template. Rejects on empty template or recipient. */
  send(template: string, to: string, variables: Record<string, string>): Promise<SendResult>;
  /** Parse a provider status callback; null if the request is not understood. */
  parseCallback(req: CallbackRequest): MessageCallback | null;
}

export interface SmsProvider {
  /** Send a plain SMS (driver OTP). Rejects on empty recipient or body. */
  send(to: string, body: string): Promise<{ id: string }>;
}

export interface GeoPoint {
  lat: number;
  lng: number;
}

export type GeocodeQuality = 'rooftop' | 'street' | 'area' | 'pincode';

export interface GeocodeQuery {
  address: string;
  pincode?: string;
  city?: string;
  state?: string;
}

export interface GeocodeResult {
  point: GeoPoint;
  quality: GeocodeQuality;
  source: string;
}

export interface Geocoder {
  /** Resolves an address; returns null (never throws) when nothing matches. */
  geocode(query: GeocodeQuery): Promise<GeocodeResult | null>;
}

export interface TrafficQuery {
  zoneId: string;
  vehicleClass: string;
  at: Date;
}

export interface TrafficFactor {
  /** actual / free-flow travel time; positive and finite. */
  factor: number;
  source: string;
}

export interface TrafficSource {
  factor(query: TrafficQuery): Promise<TrafficFactor>;
}
