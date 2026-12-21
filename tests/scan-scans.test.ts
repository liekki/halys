import { accuracyTest } from './scanAccuracy';
import { sameTiles } from './scanPhotos';

accuracyTest('the scans it was made from', sameTiles, 1);
